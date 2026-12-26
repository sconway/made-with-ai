package app.decorait.core

import app.decorait.core.image.ImageTools
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.plan.PlanPath
import app.decorait.core.plan.PlanShape
import app.decorait.core.plan.PlanText
import app.decorait.core.plan.Pt
import app.decorait.core.plan.Sketch
import app.decorait.core.plan.read.Around
import app.decorait.core.plan.read.Asking
import app.decorait.core.plan.read.Bounds
import app.decorait.core.plan.read.Drawing
import app.decorait.core.plan.read.Furnish
import app.decorait.core.plan.read.Layer
import app.decorait.core.plan.read.Marked
import app.decorait.core.plan.read.PartKind
import app.decorait.core.plan.read.Parts
import app.decorait.core.plan.read.Reading
import app.decorait.core.plan.read.RoomName
import app.decorait.core.plan.read.Sure
import app.decorait.core.plan.read.Thing
import app.decorait.core.plan.read.away
import app.decorait.core.plan.read.furnitureNamed
import app.decorait.core.plan.read.furnitureTitle
import app.decorait.core.plan.read.plain
import app.decorait.core.plan.read.similar
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.io.encoding.Base64
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** What was found, how many, and whether it's shown. */
class FoundKind internal constructor(val kind: PartKind, val count: Int?, val shown: Boolean, /** Has lines of its own to show or hide. */ val drawn: Boolean) {
    val label get() = if (count == null) kind.label else "${kind.label} $count"
}

class PieceChoice internal constructor(/** "" is up to the app; "none" stays lines. */ val id: String, val name: String)
class PieceRoom internal constructor(/** null: not of one room. */ val name: String?, val pieces: List<PieceChoice>)

/** "What is this?" about something in the drawing. */
class PartQuestion internal constructor(
    val title: String, val about: String?, val kind: PartKind,
    /** "Also change 4 more like this"; null: there are none. */
    val alike: String?, val changesAlike: Boolean,
    /** For furniture: what it becomes, of [pieces]. */
    val piece: PieceChoice?, val pieces: List<PieceRoom>, val becomes: String?,
    /** "2 of 5", while going through the ones to check. */
    val step: String?, val next: String?,
)

/** About some words in the drawing. */
class RoomQuestion internal constructor(internal val text: Int, val words: String, /** null: it isn't a room's name. */ val name: String?, val problem: String? = null)

enum class ImportCheck { BUSY, DONE, UNAVAILABLE }

/** The "Check what we found" step of bringing in a DXF or PDF file. */
data class ImportState(
    val open: Boolean = false,
    val file: String = "",
    val check: ImportCheck = ImportCheck.BUSY,
    val status: String = "",
    /** Some things could go either way: [ImportModel.walk] goes through them. */
    val unsure: Boolean = false,

    /** "30.5 × 20.5 ft", or "Size unknown"; null: there's nothing to measure. */
    val size: String? = null,
    val sizeGuessed: Boolean = false,
    val width: String = "",
    val depth: String = "",
    val sizeNote: String = "",

    val found: List<FoundKind> = emptyList(),
    val part: PartQuestion? = null,
    val room: RoomQuestion? = null,

    // ── What to draw, as in the plan's editor ──
    val shapes: List<PlanShape> = emptyList(),
    val over: List<PlanShape> = emptyList(),
    val zoom: Double = 1.0,
    val panX: Double = 0.0,
    val panY: Double = 0.0,
    val described: String = "",
    /** Making the plan. */
    val busy: Boolean = false,
) {
    val sizeWarning get() = if (sizeGuessed) "No scale was found in this drawing, so the size is a guess." else null
}

/** Checking what a DXF or PDF file was read as, before it becomes a floor plan. Drawn by both apps. */
class ImportModel internal constructor(private val scope: CoroutineScope, private val worker: CoroutineDispatcher, private val api: Api, private val images: ImageTools, private val done: (Reading, Reading.Built) -> Unit) {
    private val _state = MutableStateFlow(ImportState())
    val state: StateFlow<ImportState> = _state.asStateFlow()

    private class Target(val layer: Layer, val thing: Thing?) { val marked: Marked get() = thing ?: layer; val kind get() = thing?.kind ?: layer.kind }
    /** Something to draw and touch: a thing, or what's left of a layer. */
    private class Bit(val of: Target, val parts: Parts, val box: Bounds?, /** Small enough to be touched anywhere in it. */ val small: Boolean, val steps: DoubleArray)

    private var reading: Reading? = null
    private var bits: List<Bit> = emptyList()
    private var sheet = Sheet(Bounds(0.0, 0.0, 1.0, 1.0))
    private var hidden = setOf(PartKind.ANNOTATION)
    private var target: Target? = null
    private var alike = false
    private var walking: List<Thing>? = null
    private var step = 0
    private var counts: Map<PartKind, Int> = emptyMap()
    private var dropped: Map<Int, String> = emptyMap()
    private var asking: Job? = null
    private var counting: Job? = null
    private var building: Job? = null

    internal fun begin(r: Reading) {
        clear()
        reading = r
        val d = r.drawing
        sheet = Sheet(d.around())
        // Walls last, over the rest.
        bits = r.layers.sortedBy { it.kind == PartKind.WALL }.flatMap { g -> d.bits(g) }
        _state.value = ImportState(open = true, file = r.file)
        show()
        fit()
        recount()
        asking = scope.launch {
            try {
                val copy = r.copy()
                val body = withContext(worker) { Asking.of(copy) { drawing, w, h -> images.plan(drawing, w, h, emptyMap())?.let { "data:image/png;base64," + Base64.encode(it) } } } ?: throw ApiException(null, "NO_PICTURE", "the drawing couldn’t be made into a picture")
                val answer = api.classifyPlan(body)
                Asking.answered(r, answer)
                _state.update { it.copy(check = ImportCheck.DONE) }
                show()
                recount()
            } catch (e: ApiException) {
                problem = e.message.trimEnd('.')
                _state.update { it.copy(check = ImportCheck.UNAVAILABLE) }
                show()
            }
        }
    }

    private var problem = ""

    fun cancel() = clear()

    internal fun clear() {
        listOf(asking, counting, building).forEach { it?.cancel() }
        reading = null; bits = emptyList(); made = null; target = null; walking = null; counts = emptyMap(); dropped = emptyMap(); hidden = setOf(PartKind.ANNOTATION); problem = ""; seen = false; from = null
        _state.value = ImportState()
    }

    /** "Import layout" */
    fun finish() {
        val r = reading ?: return
        if (_state.value.busy) return
        asking?.cancel()
        letGo()
        _state.update { it.copy(busy = true) }
        val copy = r.copy()
        building = scope.launch {
            val built = withContext(worker) { copy.names = copy.names.filter { it.name.isNotBlank() }; copy.build() }
            clear()
            done(copy, built)
        }
    }

    // ── What each thing is ──────────────────────────────────────────────────

    private fun unsure(t: Marked) = _state.value.check == ImportCheck.DONE && !t.chosen && t.ai != null && t.first != null && t.ai != t.first && (t.ai!!.structural || t.first!!.structural)
    private fun others() = target?.thing?.takeIf { alike }?.let { reading?.similar(it) }.orEmpty()

    fun changeAlike(on: Boolean) { alike = on; show() }

    fun choose(kind: PartKind) {
        val t = target ?: return
        val r = reading ?: return
        if (t.thing != null) for (x in listOf(t.thing) + others()) {
            x.kind = kind
            x.chosen = true // also when it's the same: they've confirmed it
            if (kind != PartKind.ANNOTATION) r.layers.first { x in it.things }.shown = true
        } else {
            t.layer.kind = kind
            t.layer.chosen = true
            t.layer.shown = kind != PartKind.ANNOTATION || t.layer.things.any { x -> x.kind.let { it != null && it != PartKind.ANNOTATION } }
        }
        recount()
        // Furniture stays, for its type to be picked.
        if (kind == PartKind.FURNITURE) show() else next()
    }

    /** What a piece has when nothing's picked for it. */
    private fun Thing.usual(g: Layer) = g.piece.takeIf { g.pieceChosen } ?: aiPiece ?: if (kind != null) null else g.aiPiece

    private fun automatic(t: Target): String? {
        val x = t.thing ?: return t.layer.aiPiece ?: if (t.layer.of == Layer.Of.BLOCK) furnitureNamed(t.layer.name) else null
        val r = reading ?: return null
        return x.usual(t.layer) ?: Furnish.guess(x.box, x.parts.strokes, r.drawing, r.scale.feetPerUnit)
    }

    fun choosePiece(id: String) {
        val t = target ?: return
        val r = reading ?: return
        if (t.thing != null) for (x in listOf(t.thing) + others()) { x.pieceChosen = id.isNotEmpty(); x.piece = id.ifEmpty { x.usual(r.layers.first { x in it.things }) } }
        else { t.layer.pieceChosen = id.isNotEmpty(); t.layer.piece = id.ifEmpty { t.layer.aiPiece } }
        show()
        recount()
    }

    /** One after another, the things that could go either way. */
    fun walk() { walking = reading?.things?.filter(::unsure)?.ifEmpty { null }; step = -1; next() }

    /** Skip this one, or go on. */
    fun next() {
        val all = walking ?: return letGo()
        // Not the ones changed along the way.
        do step++ while (step < all.size && !unsure(all[step]))
        val t = all.getOrNull(step) ?: return letGo()
        pick(Target(reading!!.layers.first { t in it.things }, t))
        look(t)
    }

    fun letGo() { target = null; walking = null; _state.update { it.copy(room = null) }; show() }

    private fun pick(t: Target) { target = t; alike = t.thing != null && unsure(t.thing); _state.update { it.copy(room = null) }; show() }

    // ── Names of rooms ──────────────────────────────────────────────────────

    private fun about(text: Int) {
        val r = reading ?: return
        target = null
        walking = null
        _state.update { it.copy(room = RoomQuestion(text, r.drawing.texts[text].text, r.names.find { it.text == text }?.name)) }
        show()
    }

    fun nameRoom(name: String) {
        val room = _state.value.room ?: return
        val r = reading ?: return
        if (name.isBlank()) return _state.update { it.copy(room = RoomQuestion(room.text, room.words, room.name, "Enter a name, or choose Not a room.")) }
        r.names = r.names.map { if (it.text == room.text) RoomName(it.text, name.trim()) else it }
        letGo()
    }

    fun notARoom() {
        val room = _state.value.room ?: return
        val r = reading ?: return
        dropped = dropped + (room.text to room.name.orEmpty())
        r.names = r.names.filter { it.text != room.text }
        letGo()
    }

    fun useAsRoom() {
        val room = _state.value.room ?: return
        val r = reading ?: return
        r.names += RoomName(room.text, dropped[room.text]?.ifBlank { null } ?: room.words.trim().ifEmpty { "Room" })
        about(room.text)
    }

    // ── Its size ────────────────────────────────────────────────────────────

    /** As typed, in feet. The other one follows. */
    fun resize(width: String?, depth: String?) {
        val r = reading ?: return
        val s = _state.value
        fun typed(v: String?, was: String) = v?.trim()?.replace(',', '.')?.takeIf { it != was || s.sizeGuessed }?.toDoubleOrNull()?.takeIf { it > 0 && it <= 2000 }
        val w = typed(width, s.width)
        val d = typed(depth, s.depth)
        if (w != null && (w.toString() != s.width || d == null || d.toString() == s.depth)) r.resize(true, w) else if (d != null) r.resize(false, d) else return
        show()
        recount()
    }

    // ── What's shown ────────────────────────────────────────────────────────

    fun show(kind: PartKind, on: Boolean) { hidden = if (on) hidden - kind else hidden + kind; show() }

    /** From the same work the import does, so they're what they'll get. */
    private fun recount() {
        counting?.cancel()
        val copy = reading?.copy() ?: return
        counting = scope.launch {
            delay(150)
            val l = withContext(worker) { copy.build(drawn = false) }.layout
            counts = mapOf(PartKind.WALL to l.walls.size, PartKind.DOOR to l.report.doors, PartKind.WINDOW to l.report.windows, PartKind.STAIRS to l.report.stairs, PartKind.FURNITURE to l.report.furniture)
            show()
        }
    }

    private fun show() {
        val r = reading ?: return
        val drawn = bits.filter { it.of.kind != PartKind.TEXT }.map { it.of.kind }.toSet() + if (r.unneeded.isNullOrEmpty()) emptySet() else setOf(PartKind.ANNOTATION)
        val found = (drawn + counts.filterValues { it > 0 }.keys).sorted().map { FoundKind(it, counts[it].takeIf { _ -> it in COUNTED }, it !in hidden, it in drawn) }
        val many = r.things.count(::unsure)
        _state.update { s ->
            val guessed = r.scale.sure == Sure.LOW || r.scale.sure == Sure.NONE
            val size = r.size
            s.copy(
                status = when (s.check) {
                    ImportCheck.BUSY -> "AI is checking the drawing. You can start fixing things now."
                    ImportCheck.UNAVAILABLE -> "AI check unavailable ($problem). These are automatic guesses, so check the doors and windows."
                    ImportCheck.DONE -> if (many > 0) "AI checked the drawing. $many thing${if (many == 1) "" else "s"} could go either way." else "AI checked the drawing. Tap anything that looks wrong to change it."
                },
                unsure = many > 0, found = found, part = target?.let(::question),
                size = size?.let { if (guessed) "Size unknown" else "${plain(it.first)} × ${plain(it.second)} ft" }, sizeGuessed = guessed && size != null, width = size?.first?.let(::plain).orEmpty(), depth = size?.second?.let(::plain).orEmpty(),
                sizeNote = when {
                    r.scale.source == "size you entered" -> "Scaled to the size you entered."
                    guessed -> "This is a guess (${r.scale.source}). Type the real width or depth and the rest scales to match."
                    else -> "Scale from the ${if (r.scale.source == "file units") "file’s units" else r.scale.source}. If it’s off, type the real width or depth."
                },
                shapes = shapes(r), over = over(r),
                described = "The imported drawing, with " + found.filter { it.count != null }.joinToString { "${it.count} ${it.kind.label.lowercase()}" }.ifEmpty { "its parts in color" } + ". Tap anything to change what it is, or a room name to rename it.",
            )
        }
    }

    private fun question(t: Target): PartQuestion {
        val x = t.thing
        val g = t.layer
        val either = x != null && unsure(x)
        val like = x?.let { reading?.similar(it)?.size } ?: 0
        val furniture = t.kind == PartKind.FURNITURE
        val auto = if (furniture) automatic(t) else null
        val usual = PieceChoice("", "Automatic" + if (auto != null && auto != Marked.AS_DRAWN) " (${furnitureTitle(auto)})" else "")
        val asDrawn = PieceChoice(Marked.AS_DRAWN, "Keep as drawn lines")
        val picked = t.marked.piece.takeIf { t.marked.pieceChosen }
        val piece = picked ?: auto
        fun a(id: String) = furnitureTitle(id).lowercase().let { if (it[0] in "aeiou") "an $it" else "a $it" }
        val shapes = g.parts.count
        return PartQuestion(
            title = if (either) "AI thinks this is ${x.ai!!.said()}" else if (x != null) "What is this?" else "What is this layer?",
            about = if (either) "Its shape looks like ${x.first!!.said()}" else if (x != null) "${plain(x.w)} × ${plain(x.h)} ft" else "Changes all of “${g.name}” ($shapes shape${if (shapes == 1) "" else "s"}).",
            kind = t.kind, alike = if (like > 0) "Also change $like more like this" else null, changesAlike = alike,
            piece = if (!furniture) null else when (picked) { null -> usual; Marked.AS_DRAWN -> asDrawn; else -> PieceChoice(picked, furnitureTitle(picked)) },
            pieces = if (!furniture) emptyList() else listOf(PieceRoom(null, listOf(usual, asDrawn))) + Furnish.rooms.map { (room, ids) -> PieceRoom(room, ids.map { PieceChoice(it, furnitureTitle(it)) }) },
            becomes = if (!furniture) null else when {
                piece == Marked.AS_DRAWN -> "Stays as drawn lines."
                x == null -> if (piece != null) "Each piece becomes ${a(piece)} where it’s the right size." else "Each piece gets its own type where one can be found. The rest stay as drawn lines."
                piece == null -> "Stays as drawn lines: no type found. Pick one to make it movable furniture."
                !Furnish.fits(piece, x.w, x.h) -> "Stays as drawn lines: it isn’t the size of ${a(piece)}."
                else -> "Becomes ${a(piece)}."
            },
            step = walking?.let { "${step + 1} of ${it.size}" }, next = walking?.let { if (either) "Skip" else "Next" },
        )
    }

    private fun PartKind.said() = when (this) { PartKind.WALL -> "a wall"; PartKind.DOOR -> "a door"; PartKind.WINDOW -> "a window"; PartKind.FURNITURE -> "furniture"; PartKind.STAIRS -> "stairs"; PartKind.DETAIL -> "drawing detail"; PartKind.ANNOTATION -> "a note or dimension"; PartKind.TEXT -> "text" }

    /** What something can be said to be, and what that's called. */
    val kinds: List<PartKind> = PartKind.entries - PartKind.TEXT
    fun name(kind: PartKind): String = when (kind) { PartKind.WALL -> "Wall"; PartKind.DOOR -> "Door"; PartKind.WINDOW -> "Window"; PartKind.ANNOTATION -> "Ignore it"; else -> kind.label }

    // ── Drawing ─────────────────────────────────────────────────────────────

    /** The drawing's own units made about [ACROSS] wide. */
    private class Sheet(b: Bounds) {
        val by = ACROSS / b.longest.let { if (it > 0) it else 1.0 }
        val width = b.width * by
        val height = b.height * by
        private val left = b.minX
        private val top = b.minY
        fun x(v: Double) = (v - left) * by
        fun y(v: Double) = (v - top) * by
        fun back(x: Double, y: Double) = Pt(x / by + left, y / by + top)
    }

    private fun Drawing.around() = Around().also { b -> for (s in strokes) { b.add(s.x1, s.y1); b.add(s.x2, s.y2) }; for (a in arcs) { b.add(a.sx, a.sy); b.add(a.ex, a.ey) } }.box() ?: Bounds(0.0, 0.0, 1.0, 1.0)

    private fun Drawing.bits(g: Layer): List<Bit> {
        val inThings = g.things.flatMap { it.parts.strokes }.toSet() to g.things.flatMap { it.parts.arcs }.toSet()
        val curved = g.things.flatMap { it.parts.curves }.toSet()
        val rest = Parts(g.parts.strokes.filter { it !in inThings.first }, g.parts.arcs.filter { it !in inThings.second }, g.parts.curves.filter { it !in curved })
        val all = around().area
        return (if (rest.count > 0) listOf(Bit(Target(g, null), rest, null, false, steps(rest))) else emptyList()) + g.things.map { t ->
            val pad = t.box.longest * 0.05
            Bit(Target(g, t), t.parts, Bounds(t.box.minX - pad, t.box.minY - pad, t.box.maxX + pad, t.box.maxY + pad), t.box.area < all * 0.15, steps(t.parts))
        }
    }

    private fun Drawing.steps(p: Parts): DoubleArray {
        val out = ArrayList<Double>(p.count * 6)
        val s = sheet
        fun at(kind: Double, x: Double, y: Double) { out += kind; out += s.x(x); out += s.y(y) }
        for (i in p.strokes) { val l = strokes[i]; at(0.0, l.x1, l.y1); at(1.0, l.x2, l.y2) }
        for (i in p.arcs) {
            val a = arcs[i]
            if (a.circle) out += Sketch.arc(s.x(a.cx), s.y(a.cy), a.r * s.by, 0.0, 2 * PI)
            else { at(0.0, a.sx, a.sy); at(2.0, 2 * a.mx - (a.sx + a.ex) / 2, 2 * a.my - (a.sy + a.ey) / 2); out += s.x(a.ex); out += s.y(a.ey) }
        }
        for (i in p.curves) { val c = curves[i]; at(0.0, c.x0, c.y0); at(3.0, c.x1, c.y1); out += s.x(c.x2); out += s.y(c.y2); out += s.x(c.x3); out += s.y(c.y3) }
        return out.toDoubleArray()
    }

    /** The plan as last drawn, and what it was drawn from: phones needn't draw the same again. */
    private var made: Pair<List<Any>, List<PlanShape>>? = null

    private fun shapes(r: Reading): List<PlanShape> {
        val words = texts(r)
        val from = listOf(bits, bits.map { it.of.kind }, hidden, words)
        made?.takeIf { it.first == from }?.let { return it.second }
        val out = ArrayList<PlanShape>()
        for (u in bits) {
            val kind = u.of.kind
            if (kind in hidden || kind == PartKind.TEXT) continue
            val quiet = kind == PartKind.ANNOTATION
            val width = when (kind) { PartKind.WALL -> 1.6; PartKind.DOOR, PartKind.WINDOW -> 1.4; else -> 1.1 }
            out += PlanPath(u.steps, null, if (quiet) 0xFFC4C8CF else kind.color, width, if (quiet) listOf(3.0, 3.0) else emptyList(), true, steady = true)
        }
        for ((i, said, look) in words) { val t = r.drawing.texts[i]; out += PlanText(said, sheet.x(t.x), sheet.y(t.y), t.height * sheet.by, look, look == ROOM, 0.5, t.rotation, null) }
        made = from to out
        return out
    }

    /** The words that show: which, what they say, and in what color. */
    private fun texts(r: Reading): List<Triple<Int, String, Long>> {
        val names = r.names.associate { it.text to it.name }
        return r.layers.flatMap { g ->
            if (g.kind in hidden && g.kind != PartKind.TEXT) emptyList() else g.texts.mapNotNull { i ->
                val name = names[i]
                if (name != null) Triple(i, name, ROOM)
                else if (r.unneeded?.contains(i) == true) (if (PartKind.ANNOTATION in hidden) null else Triple(i, r.drawing.texts[i].text, PartKind.ANNOTATION.color))
                else Triple(i, r.drawing.texts[i].text, PartKind.TEXT.color)
            }
        }
    }

    /** What's picked, and rings around what could go either way. */
    private fun over(r: Reading): List<PlanShape> {
        val out = ArrayList<PlanShape>()
        fun box(b: Bounds) = doubleArrayOf(0.0, sheet.x(b.minX), sheet.y(b.minY), 1.0, sheet.x(b.maxX), sheet.y(b.minY), 1.0, sheet.x(b.maxX), sheet.y(b.maxY), 1.0, sheet.x(b.minX), sheet.y(b.maxY), 4.0)
        target?.let { t ->
            val u = bits.find { it.of.thing === t.thing && it.of.layer === t.layer } ?: return@let
            if (u.small) out += PlanPath(box(u.box!!), PICKED_FILL, null, 0.0, emptyList(), false)
            out += PlanPath(u.steps, null, PICKED, 2.6, emptyList(), true, steady = true)
        }
        _state.value.room?.let { q -> val t = r.drawing.texts[q.text]; out += PlanPath(box(Bounds(t.x - t.wide() / 2, t.y - t.height * 0.7, t.x + t.wide() / 2, t.y + t.height * 0.7)), PICKED_FILL, PICKED, 1.5, emptyList(), false, steady = true) }
        for (t in r.things) if (unsure(t)) {
            val b = t.box
            val pad = ACROSS * 0.012 / sheet.by
            // A ring around something long would go around everything.
            val ring = if (b.longest * sheet.by > ACROSS * 0.2) box(Bounds(b.minX - pad, b.minY - pad, b.maxX + pad, b.maxY + pad)) else (Sketch.arc(sheet.x((b.minX + b.maxX) / 2), sheet.y((b.minY + b.maxY) / 2), (b.longest * 0.75) * sheet.by + ACROSS * 0.006, 0.0, 2 * PI) + 4.0).toDoubleArray()
            out += PlanPath(ring, null, PartKind.FURNITURE.color, 1.5, listOf(4.0, 3.0), false, steady = true)
        }
        return out
    }

    private fun app.decorait.core.plan.read.Lettering.wide() = text.length * height * 0.6

    // ── Touches, in the view's points ───────────────────────────────────────

    private var viewWidth = 0.0
    private var viewHeight = 0.0
    private var seen = false
    private var from: Pt? = null
    private var last = Pt(0.0, 0.0)
    private var moved = false

    fun size(width: Double, height: Double) {
        if (width <= 0 || height <= 0 || width == viewWidth && height == viewHeight) return
        val dx = (width - viewWidth) / 2
        val dy = (height - viewHeight) / 2
        viewWidth = width
        viewHeight = height
        if (!seen) return fit()
        _state.update { it.copy(panX = it.panX + dx, panY = it.panY + dy) }
        reveal()
    }

    private val whole get() = min(viewWidth / max(sheet.width, 1.0), viewHeight / max(sheet.height, 1.0)) * 0.94

    fun fit() {
        if (viewWidth <= 0 || reading == null) return
        seen = true
        _state.update { it.copy(zoom = whole, panX = (viewWidth - sheet.width * whole) / 2, panY = (viewHeight - sheet.height * whole) / 2) }
    }

    fun press(x: Double, y: Double) { from = Pt(x, y); last = Pt(x, y); moved = false }
    fun moveTo(x: Double, y: Double) {
        val start = from ?: return
        if (!moved && hypot(x - start.x, y - start.y) < SLOP) return
        moved = true
        val (px, py) = last
        last = Pt(x, y)
        _state.update { it.copy(panX = it.panX + x - px, panY = it.panY + y - py) }
    }
    fun lift(x: Double, y: Double) { if (from != null && !moved) tap(x, y); from = null }
    fun takeBack() { from = null }
    fun pinch(by: Double, x: Double, y: Double, dx: Double, dy: Double) = _state.update { s ->
        val zoom = (s.zoom * by).coerceIn(whole * 0.5, whole * 60)
        s.copy(zoom = zoom, panX = x - (x - dx - s.panX) / s.zoom * zoom, panY = y - (y - dy - s.panY) / s.zoom * zoom)
    }
    fun zoomIn() = pinch(1.4, viewWidth / 2, viewHeight / 2, 0.0, 0.0)
    fun zoomOut() = pinch(1 / 1.4, viewWidth / 2, viewHeight / 2, 0.0, 0.0)

    /** Where things overlap, the most particular: words, then the smallest thing, then the layer. */
    private fun tap(x: Double, y: Double) {
        val r = reading ?: return
        val s = _state.value
        val p = sheet.back((x - s.panX) / s.zoom, (y - s.panY) / s.zoom)
        val point = 1 / (s.zoom * sheet.by)
        val d = r.drawing
        texts(r).map { it.first }.filter { i ->
            val t = d.texts[i]
            val a = -t.rotation * PI / 180
            val dx = (p.x - t.x) * cos(a) - (p.y - t.y) * sin(a)
            val dy = (p.x - t.x) * sin(a) + (p.y - t.y) * cos(a)
            abs(dx) <= max(t.wide() / 2, 6 * point) && abs(dy) <= max(t.height * 0.7, 8 * point)
        }.minByOrNull { hypot(d.texts[it].x - p.x, d.texts[it].y - p.y) }?.let { return about(it) }

        val shown = bits.filter { it.of.kind != PartKind.TEXT && it.of.kind !in hidden }
        val things = shown.filter { it.box != null }
        fun near(u: Bit, reach: Double) = u.box.let { it == null || Bounds(it.minX - reach, it.minY - reach, it.maxX + reach, it.maxY + reach).contains(p.x, p.y) }
        val hit = things.filter { near(it, REACH * point) && if (it.small) it.box!!.contains(p.x, p.y) else d.away(it.parts, p.x, p.y) <= REACH * point }.minByOrNull { it.box!!.area }
            ?: shown.filter { it.box == null }.map { it to d.away(it.parts, p.x, p.y) }.filter { it.second <= REACH * point }.minByOrNull { it.second }?.first
            ?: things.filter { it.small && near(it, REACH * point) }.minByOrNull { d.away(it.parts, p.x, p.y) }
        walking = null
        if (hit == null) letGo() else pick(hit.of)
    }

    /** Close enough to see what it is. */
    private fun look(t: Thing) {
        if (viewWidth <= 0) return
        val side = max(t.box.longest * sheet.by, 1.0)
        val zoom = (min(viewWidth, viewHeight) * 0.35 / side).coerceIn(whole, whole * 8)
        val x = sheet.x((t.box.minX + t.box.maxX) / 2)
        val y = sheet.y((t.box.minY + t.box.maxY) / 2)
        _state.update { it.copy(zoom = zoom, panX = viewWidth / 2 - x * zoom, panY = viewHeight / 2 - y * zoom) }
    }

    /** The panel that asks about something mustn't push it out of sight. */
    private fun reveal() {
        val b = target?.thing?.box ?: _state.value.room?.let { q -> reading?.drawing?.texts?.get(q.text)?.let { Bounds(it.x, it.y, it.x, it.y) } } ?: return
        _state.update { s ->
            val x = sheet.x((b.minX + b.maxX) / 2) * s.zoom + s.panX
            val y = sheet.y((b.minY + b.maxY) / 2) * s.zoom + s.panY
            s.copy(panX = s.panX + x.coerceIn(MARGIN, max(MARGIN, viewWidth - MARGIN)) - x, panY = s.panY + y.coerceIn(MARGIN, max(MARGIN, viewHeight - MARGIN)) - y)
        }
    }

    private companion object {
        const val ACROSS = 1000.0
        const val ROOM = 0xFF7C3AED
        const val PICKED = 0xFF4F46E5
        const val PICKED_FILL = 0x1F4F46E5L
        const val SLOP = 8.0
        const val REACH = 14.0
        const val MARGIN = 48.0
        val COUNTED = setOf(PartKind.WALL, PartKind.DOOR, PartKind.WINDOW, PartKind.STAIRS, PartKind.FURNITURE)
    }
}
