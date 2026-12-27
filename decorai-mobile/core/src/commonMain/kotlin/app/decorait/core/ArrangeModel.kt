package app.decorait.core

import app.decorait.core.area.AreaRuns
import app.decorait.core.area.Box
import app.decorait.core.area.Outliner
import app.decorait.core.area.Segment
import app.decorait.core.area.Segments
import app.decorait.core.area.rounded
import app.decorait.core.area.u
import app.decorait.core.arrange.Bounds
import app.decorait.core.arrange.Cells
import app.decorait.core.arrange.Glb
import app.decorait.core.arrange.Model3d
import app.decorait.core.arrange.Part
import app.decorait.core.arrange.Place
import app.decorait.core.arrange.Shapes
import app.decorait.core.arrange.Soft
import app.decorait.core.arrange.blend
import app.decorait.core.arrange.copy
import app.decorait.core.arrange.fill
import app.decorait.core.arrange.frame
import app.decorait.core.arrange.over
import app.decorait.core.arrange.piece
import app.decorait.core.arrange.resized
import app.decorait.core.arrange.sample
import app.decorait.core.arrange.tint
import app.decorait.core.auth.Session
import app.decorait.core.design.PixelSize
import app.decorait.core.image.ImageTools
import app.decorait.core.image.Pixels
import app.decorait.core.image.heavy
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.AppConfig
import app.decorait.core.net.ArrangedPiece
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/** A picture to lay over the room, stretched to this place (fractions of it). Its colors are multiplied by how see-through they are. */
class ArrangeLayer internal constructor(val pixels: Pixels, val left: Double, val top: Double, val width: Double, val height: Double)

/** The ring round the picked piece's foot, in points (dp) from the picture's top left. The knob is where its front points. */
data class ArrangeRing(val x: Double, val y: Double, val acrossRadius: Double, val downRadius: Double, val knobX: Double, val knobY: Double)

/** Furniture that can be moved, for a screen reader to pick by name. */
data class ArrangeThing(val id: String, val name: String, val selected: Boolean)

data class ArrangeState(
    /** This server offers it. */
    val available: Boolean = false,
    val open: Boolean = false,
    val picture: Picture? = null,
    /** The picture's; 0 until it has been read. */
    val width: Int = 0,
    val height: Int = 0,
    /** The furniture has been found: it can be moved. */
    val ready: Boolean = false,
    /** The line under the picture, and whether something is being waited for. */
    val status: String = "",
    val working: Boolean = false,
    /** The room without what's been moved; null is [picture] as it is. */
    val room: Pixels? = null,
    /** Back to front, over the room. */
    val layers: List<ArrangeLayer> = emptyList(),
    /** Round the picked piece, over everything. */
    val outline: ArrangeLayer? = null,
    val ring: ArrangeRing? = null,
    val things: List<ArrangeThing> = emptyList(),
    /** The picked piece: "Chair 2". */
    val selected: String? = null,
    val rotating: Boolean = false,
    /** "15°" */
    val angle: String = "0°",
    val turned: Boolean = false,
    val canUndo: Boolean = false,
    val moved: Boolean = false,
    /** Being applied: nothing can be changed, or closed. */
    val applying: Boolean = false,
) {
    val canRotate get() = selected != null && !applying
    val canApply get() = moved && !applying
    val applyLabel get() = "Apply · 1 token"
}

/**
 * Moving the furniture on the picture itself: the web app's src/rearrange.js,
 * which explains it. Drawn by both apps.
 */
class ArrangeModel internal constructor(
    private val scope: CoroutineScope,
    worker: CoroutineDispatcher,
    private val session: StateFlow<Session?>,
    private val api: Api,
    private val images: ImageTools,
    private val redesign: RedesignModel,
    private val outliner: Outliner,
    private val config: suspend () -> AppConfig,
    private val premiumLeft: () -> Int,
    /** Offer more premium designs. false: none are on sale here. */
    private val onOut: () -> Boolean,
    /** Offered while the server only has it in preview, too: for builds that aren't in a store. */
    private val previews: Boolean,
) {
    /** What's on the screen never waits for a request being put together, or a 3D copy being fitted. */
    private val drawer = worker.limitedParallelism(1)
    private val maker = worker.limitedParallelism(1)
    private val fitter = worker.limitedParallelism(1)
    private val _state = MutableStateFlow(ArrangeState())
    val state: StateFlow<ArrangeState> = _state.asStateFlow()

    /** An outline at the size masks are worked out at. */
    private class Found(val s: Segment, val bits: BooleanArray)

    /** What it looks like where it stood: made when first needed. */
    private class Shape(val mask: BooleanArray, val soft: Soft, val part: Part, val line: Part)

    /** A 3D drawing of it, at one place and turn. */
    private class Turned(val at: Place, val turn: Double, val fine: Boolean, val part: Part, val box: Box, val line: Part?)

    private sealed interface Copy
    private object Making : Copy
    private class Ready(val model: Model3d, /** All of the piece, as a JPEG. */ val picture: ByteArray) : Copy
    private class Failed(val status: Int?) : Copy

    private class Piece(val id: String, val label: String, val members: List<String>, val own: BooleanArray, val box: Box) {
        var name = Segments.name(Segment(id, label, BooleanArray(1), 1, 1))
        val loaded = members.size > 1
        /** Runs off the photo: the model has to make up the rest of it. */
        val cut = box.left < EDGE || box.right > 1 - EDGE || box.bottom > 1 - EDGE
        val from = Place((box.left + box.right) / 2, box.bottom, 1.0)
        var at = from
        /** Degrees from how it stood in the photo; 0 is the photo's own picture of it. */
        var turn = 0.0
        var copy: Copy? = null
        var shape: Shape? = null
        var turned: Turned? = null
        /** This phone couldn't draw it. */
        var broken = false
        val changed get() = Shapes.isChanged(box, at, turn)
        val sentence get() = name.lowercase().let { if (it.last().isDigit()) it else "the $it" }
    }

    /** Places the model has cleared. [made]: its picture. */
    private class Layer(val ids: List<String>, val mask: BooleanArray, val made: ByteArray, val size: PixelSize, val soft: Soft, val around: Bounds, val drift: Cells)

    private class CopyMade(val label: String, val box: Box, val made: Deferred<Result<Pair<ByteArray, ByteArray>>>)

    /** What was cleared and copied on a picture, so coming back to it doesn't do (and pay for) it again. */
    private class Kept(val layers: MutableList<Layer> = mutableListOf(), var copies: List<CopyMade> = emptyList())

    private class Drag(val before: List<Pair<Place, Double>>, val x: Double, val y: Double, /** Turning, from this angle on the ring. */ val ring: ArrangeRing? = null, val angle: Double = 0.0, val turn: Double = 0.0) {
        var moved = false
        var dx = 0.0
        var dy = 0.0
    }

    private class Sheet(val picture: Picture, val bytes: ByteArray, val size: PixelSize, val kept: Kept) {
        /** Drawn at, on the screen. */
        val view = AreaRuns.within(size, VIEW_EDGE)
        /** Masks are worked out at. */
        val work = min(WORK_WIDTH, size.width).let { PixelSize(it, max(1, rounded(it.toDouble() * size.height / size.width))) }
        val n = work.width * work.height
        var found = emptyList<Found>()
        var pieces = emptyList<Piece>()
        var horizon = 0.5
        var photo: Pixels? = null
        var selected: Piece? = null
        /** The piece Rotate was pressed for. */
        var turning: Piece? = null
        val history = mutableListOf<List<Pair<Place, Double>>>()
        var drag: Drag? = null
        var room: Pixels? = null
        var roomKey = ""
        var clearing: Deferred<ApiException?>? = null
        var clearSoon: Job? = null
        var clearFailed: ApiException? = null
        /** Said instead of anything else, until something changes. */
        var said: String? = null
        var applying: String? = null

        val changed get() = pieces.filter { it.changed }
        val waiting get() = changed.filter { p -> kept.layers.none { p.id in it.ids } }
        fun snapshot() = pieces.map { it.at to it.turn }
        fun bits(which: (Segment) -> Boolean) = Shapes.union(found.filter { which(it.s) }.map { it.bits }, n)
        fun roomKey() = changed.joinToString { it.id } + "/" + kept.layers.size
    }

    private var sheet: Sheet? = null
    private var opening: Job? = null
    private var applying: Job? = null
    private val kept = LinkedHashMap<String, Kept>()
    private var across = 0.0
    private var drawing = false
    private val Sheet.isOpen get() = sheet === this

    init {
        scope.launch {
            var was = session.value?.userId
            session.collect { s ->
                if (s?.userId != was && was != null) forget()
                was = s?.userId ?: was
                offer()
            }
        }
    }

    private suspend fun offer() {
        val mode = try { config().rearrange } catch (_: ApiException) { return }
        _state.update { it.copy(available = mode == "on" || (mode == "preview" && previews)) }
    }

    // ── Opening ─────────────────────────────────────────────────────────────

    /** On the version on show. */
    fun open() {
        val s = redesign.state.value
        val picture = s.shown ?: return
        if (s.busy || !_state.value.available) return
        redesign.clearProblem()
        // Clearing the room costs us before Apply costs them: only for someone who can go on to Apply.
        if (session.value == null) return redesign.problem("Sign in to move the furniture.")
        if (premiumLeft() < 1) return if (onOut()) Unit else redesign.problem("Moving the furniture takes 1 premium token, and you’re out of them.")
        drop()
        _state.update { ArrangeState(available = it.available, open = true, picture = picture, status = "Finding the furniture…", working = true) }
        opening = scope.launch {
            val problem = try {
                if (start(picture)) null else "Couldn’t find furniture to move in this photo."
            } catch (_: ApiException) {
                "Couldn’t find the furniture in this photo. Try again."
            }
            if (problem != null) { drop(); redesign.problem(problem) }
        }
    }

    private suspend fun start(picture: Picture): Boolean {
        val bytes = redesign.bytes(picture.id) ?: throw AreaRuns.unreadable()
        val size = AreaRuns.workSize(withContext(drawer) { images.size(bytes) } ?: throw AreaRuns.unreadable())
        _state.update { it.copy(width = size.width, height = size.height) }
        val small = outliner.small(bytes, size)
        val sets = coroutineScope {
            suspend fun orNone(set: String) = try { outliner.find(picture.id, set, small) } catch (_: ApiException) { emptyList() }
            // The first sends the picture; the others then needn't.
            val surfaces = orNone(Outliner.SURFACES)
            // Without the walls and floor it still works, a little less exactly.
            val things = async { try { Result.success(outliner.find(picture.id, Outliner.THINGS, small)) } catch (e: ApiException) { Result.failure(e) } }
            val more = async { orNone(Outliner.ARRANGE) }
            listOf(surfaces, things.await().getOrThrow(), more.await())
        }
        // Two sets can both have a "sofa-0".
        val all = Segments.cleaned(sets.flatMapIndexed { k, list -> list.map { Segment("$k:${it.id}", it.label, it.bits, it.gw, it.gh, it.png) } }).filter { it.box != null && it.png != null }
        val sheet = Sheet(picture, bytes, size, keep(picture.id))
        val w = sheet.work.width
        val h = sheet.work.height
        val found = withContext(drawer) {
            sheet.photo = heavy { images.pixels(bytes, sheet.view) } ?: throw AreaRuns.unreadable()
            val planned = Shapes.planPieces(all)
            if (planned.isEmpty()) return@withContext false
            sheet.found = heavy { all.mapNotNull { s -> images.pixels(s.png!!, sheet.work)?.let { p -> Found(s, BooleanArray(sheet.n) { p.rgba.u(it * 4) > 127 }) } } } ?: throw AreaRuns.unreadable()
            val pieces = planned.mapNotNull { p ->
                val own = sheet.bits { it.id in p.members }
                val b = Shapes.bounds(own, w, h) ?: return@mapNotNull null
                Piece(p.id, p.label, p.members, own, Box(b.x0.toDouble() / w, b.y0.toDouble() / h, b.x1.toDouble() / w, b.y1.toDouble() / h))
            }
            val floor = if (all.any { it.label == "floor" }) Shapes.floorTop(sheet.bits { it.label == "floor" }, w, h) else null
            sheet.horizon = Shapes.horizon(floor, pieces.map { it.label to it.box.bottom })
            sheet.pieces = pieces.filter { Shapes.standsBelow(it.box, sheet.horizon) }
            // Two chairs are "Chair 1" and "Chair 2", left to right.
            sheet.pieces.groupBy { it.name }.values.filter { it.size > 1 }.forEach { twins -> twins.sortedBy { it.from.x }.forEachIndexed { i, p -> p.name = "${p.name} ${i + 1}" } }
            sheet.pieces.isNotEmpty()
        }
        if (!found) return false
        this.sheet = sheet
        _state.update { it.copy(ready = true) }
        show(sheet)
        draw(sheet)
        return true
    }

    private fun keep(id: String): Kept {
        val own = kept.remove(id) ?: Kept()
        kept[id] = own
        while (kept.size > KEPT) kept.remove(kept.keys.first())
        return own
    }

    /** Cancel, or Back. The layout goes with it. @return false while it's being applied */
    fun close(): Boolean {
        if (_state.value.applying) return false
        drop()
        return true
    }

    private fun drop() {
        opening?.cancel()
        sheet?.clearSoon?.cancel()
        sheet = null
        _state.update { ArrangeState(available = it.available) }
    }

    private fun forget() {
        applying?.cancel()
        kept.clear()
        drop()
    }

    // ── What's on the screen ────────────────────────────────────────────────

    /** How wide the picture is on the screen, in points (dp). */
    fun setAcross(points: Double) {
        if (points <= 0 || points == across) return
        across = points
        sheet?.let(::show)
    }

    private val Sheet.down get() = across * size.height / size.width

    /** From what it looked like at [from] to where it is now. */
    private fun Sheet.layer(part: Part, from: Place, at: Place): ArrangeLayer {
        val k = at.scale / from.scale
        return ArrangeLayer(
            part.pixels, (part.x.toDouble() / view.width - from.x) * k + at.x, (part.y.toDouble() / view.height - from.foot) * k + at.foot,
            part.pixels.width.toDouble() / view.width * k, part.pixels.height.toDouble() / view.height * k,
        )
    }

    /** The box a piece takes up now (fractions of the picture). */
    private fun placed(p: Piece): Box {
        val t = p.turned.takeIf { p.turn != 0.0 } ?: return Shapes.targetBox(p.box, p.at)
        val k = p.at.scale / t.at.scale
        return Box((t.box.left - t.at.x) * k + p.at.x, (t.box.top - t.at.foot) * k + p.at.foot, (t.box.right - t.at.x) * k + p.at.x, (t.box.bottom - t.at.foot) * k + p.at.foot)
    }

    private fun Sheet.shadow(p: Piece): ArrangeLayer {
        val b = placed(p)
        val w = b.right - b.left
        val high = max(3 / max(1.0, down), w * 0.045 * size.width / size.height)
        return ArrangeLayer(softShadow, b.left, b.bottom - 2 / max(1.0, down) - high, w, high * 2)
    }

    /** Puts everything where it is now. Quick: the pictures are drawn by [draw]. */
    private fun show(sheet: Sheet) {
        if (!sheet.isOpen) return
        val moved = sheet.changed
        val layers = mutableListOf<ArrangeLayer>()
        if (moved.isNotEmpty()) {
            // A piece that hasn't moved is in the room already: it's only drawn again over something moved behind it.
            val farthest = moved.minOf { it.at.foot }
            for (p in sheet.pieces.filter { it in moved || it.at.foot > farthest }.sortedBy { it.at.foot }) {
                val shape = p.shape ?: continue
                if (p in moved) layers += sheet.shadow(p)
                val t = p.turned.takeIf { p.turn != 0.0 }
                layers += if (t != null) sheet.layer(t.part, t.at, p.at) else sheet.layer(shape.part, p.from, p.at)
            }
        }
        val picked = sheet.selected
        if (sheet.turning !== picked) sheet.turning = null
        val rotating = sheet.turning != null && picked?.copy is Ready && sheet.applying == null
        val outline = picked?.takeIf { sheet.applying == null }?.let { p ->
            val t = p.turned.takeIf { p.turn != 0.0 }
            if (t != null) t.line?.let { sheet.layer(it, t.at, p.at) } else p.shape?.let { sheet.layer(it.line, p.from, p.at) }
        }
        _state.update {
            it.copy(
                room = if (moved.isEmpty()) null else sheet.room, layers = layers, outline = outline, ring = if (rotating) sheet.ring() else null,
                things = sheet.pieces.map { p -> ArrangeThing(p.id, p.name, p === picked) }, selected = picked?.name,
                rotating = rotating, angle = "${picked?.turn?.roundToInt() ?: 0}°", turned = picked != null && picked.turn != 0.0,
                canUndo = sheet.history.isNotEmpty() && sheet.applying == null, moved = moved.isNotEmpty(), applying = sheet.applying != null,
            )
        }
        say(sheet, rotating)
    }

    private fun say(sheet: Sheet, rotating: Boolean) {
        val picked = sheet.selected
        val copy = picked?.copy
        val waiting = sheet.waiting.isNotEmpty()
        val failed = sheet.clearFailed
        val (text, working) = when {
            sheet.applying != null -> sheet.applying!! to true
            sheet.said != null -> sheet.said!! to false
            failed != null && waiting -> (if (failed.status == 429 || failed.status == 402) failed.message else "Couldn’t clear the old spot yet. Apply tries again.") to false
            copy is Making -> "Making a 3D copy of ${picked.sentence}, about a minute. You can keep moving things." to true
            copy is Failed -> (if (copy.status == 429) "You’ve rotated a lot of furniture today. Rotate is back tomorrow." else "Couldn’t make a 3D copy of this one. You can still move it, or press Rotate to try again.") to false
            rotating && picked!!.turn == 0.0 -> "Drag the ring to rotate." to false
            waiting -> "Clearing the old spot. Keep going." to true
            sheet.changed.isNotEmpty() -> "Apply makes two versions for 1 premium token." to false
            picked != null -> "${picked.name}: drag it, or press Rotate." to false
            else -> "Drag any piece of furniture." to false
        }
        _state.update { it.copy(status = text, working = working) }
    }

    /** Draws what isn't yet, the most wanted first, until everything on the screen is as it should be. */
    private fun draw(sheet: Sheet) {
        if (drawing || !sheet.isOpen) return
        drawing = true
        scope.launch {
            try {
                while (true) {
                    val open = this@ArrangeModel.sheet ?: break
                    if (!next(open)) break
                    show(open)
                }
            } finally {
                drawing = false
            }
        }
    }

    /** @return false when there's nothing left to draw */
    private suspend fun next(sheet: Sheet): Boolean {
        val moved = sheet.changed
        fun Piece.bare() = shape == null && !broken
        val bare = sheet.selected?.takeIf { it.bare() } ?: moved.find { it.bare() }
        if (bare != null) { shaped(sheet, bare); return true }
        val fine = sheet.drag == null
        val turning = moved.find { p -> p.turn != 0.0 && !p.broken && p.turned?.run { at == p.at && turn == p.turn && (this.fine || !fine) } != true }
        if (turning != null) {
            val copy = turning.copy as? Ready ?: return false
            val at = turning.at
            val turn = turning.turn
            turning.turned = withContext(drawer) { heavy { rendered(sheet, copy.model, at, turn, fine) } } ?: turning.turned.also { turning.broken = true }
            return true
        }
        val key = sheet.roomKey()
        if (moved.isNotEmpty() && sheet.roomKey != key) {
            val gone = moved.map { it.id }.toSet()
            val waiting = sheet.waiting
            for (p in sheet.pieces) if (p.bare() && (p in waiting || sheet.kept.layers.any { p.id in it.ids })) { shaped(sheet, p); return true }
            val layers = sheet.kept.layers.toList()
            sheet.room = withContext(drawer) { heavy { standIn(sheet, room(sheet, layers, gone, sheet.view), waiting) } } ?: sheet.room
            sheet.roomKey = key
            return true
        }
        // The rest while nobody is waiting: picking one up is then instant.
        val later = sheet.pieces.find { it.bare() } ?: return false
        shaped(sheet, later)
        return true
    }

    private suspend fun shaped(sheet: Sheet, p: Piece): Shape {
        p.shape?.let { return it }
        val made = withContext(drawer) { heavy { shape(sheet, p) } }
        if (made == null) { p.broken = true; throw AreaRuns.unreadable() }
        return made.also { p.shape = it }
    }

    private fun shape(sheet: Sheet, p: Piece): Shape {
        val (w, h) = sheet.work
        val mask = Shapes.completePiece(p.own, sheet.bits { it.id !in p.members }, w, h, p.label)
        val soft = Soft(Shapes.softEdge(mask, w, h, 1.0), w, h)
        val b = Shapes.bounds(mask, w, h)!!
        val photo = sheet.photo!!
        val x0 = max(0, b.x0 * photo.width / w - 1)
        val y0 = max(0, b.y0 * photo.height / h - 1)
        val x1 = min(photo.width, b.x1 * photo.width / w + 2)
        val y1 = min(photo.height, b.y1 * photo.height / h + 2)
        val out = Pixels(x1 - x0, y1 - y0, ByteArray((x1 - x0) * (y1 - y0) * 4))
        for (y in y0 until y1) for (x in x0 until x1) {
            val a = rounded(soft.at((x + 0.5) / photo.width, (y + 0.5) / photo.height))
            if (a == 0) continue
            val o = ((y - y0) * out.width + x - x0) * 4
            val i = (y * photo.width + x) * 4
            for (k in 0..2) out.rgba[o + k] = (photo.rgba.u(i + k) * a / 255).toByte()
            out.rgba[o + 3] = a.toByte()
        }
        val part = Part(x0, y0, out)
        return Shape(mask, soft, part, line(part, photo.width))
    }

    /** A line around the piece's own shape. */
    private fun line(part: Part, width: Int): Part {
        val thick = max(2.0, width * 0.0065)
        val pad = thick.toInt() + 2
        val w = part.pixels.width + pad * 2
        val h = part.pixels.height + pad * 2
        val inside = BooleanArray(w * h) { i ->
            val x = i % w - pad
            val y = i / w - pad
            x in 0 until part.pixels.width && y in 0 until part.pixels.height && part.pixels.rgba.u((y * part.pixels.width + x) * 4 + 3) > 127
        }
        val far = Shapes.distance2(inside, w, h)
        val out = ByteArray(w * h * 4)
        for (i in inside.indices) if (!inside[i]) {
            val a = (thick + 1 - kotlin.math.sqrt(far[i])).coerceIn(0.0, 1.0)
            if (a == 0.0) continue
            for (k in 0..2) out[i * 4 + k] = rounded(ACCENT[k] * a).toByte()
            out[i * 4 + 3] = rounded(255 * a).toByte()
        }
        return Part(part.x - pad, part.y - pad, Pixels(w, h, out))
    }

    private fun rendered(sheet: Sheet, model: Model3d, at: Place, turn: Double, fine: Boolean): Turned {
        val part = model.draw(sheet.view, at, turn, fine)
        return Turned(at, turn, fine, part, boxOf(part, sheet.view), if (fine) line(part, sheet.view.width) else null)
    }

    private fun boxOf(part: Part, size: PixelSize): Box {
        val p = part.pixels
        val b = Shapes.bounds(BooleanArray(p.width * p.height) { p.rgba.u(it * 4 + 3) > 127 }, p.width, p.height) ?: Bounds(0, 0, 1, 1)
        return Box((part.x + b.x0).toDouble() / size.width, (part.y + b.y0).toDouble() / size.height, (part.x + b.x1).toDouble() / size.width, (part.y + b.y1).toDouble() / size.height)
    }

    /**
     * The picture with the places of the pieces in [gone] cleared, as far as
     * they have been. A piece cleared earlier but back where it was is the
     * picture's own pixels again. Every piece it needs has its shape.
     */
    private fun room(sheet: Sheet, layers: List<Layer>, gone: Set<String>, size: PixelSize): Pixels {
        val photo = if (size == sheet.view) sheet.photo!! else images.pixels(sheet.bytes, size) ?: throw AreaRuns.unreadable()
        val used = layers.filter { l -> l.ids.any { it in gone } }
        if (used.isEmpty()) return photo.copy()
        val out = photo.copy()
        val (w, h) = sheet.work
        for (l in used) {
            // Read no larger than it is.
            val made = images.pixels(l.made, if (size.width < l.size.width) size else l.size) ?: throw AreaRuns.unreadable()
            out.blend(made, l.soft, l.around, l.drift, w, h)
        }
        val back = sheet.pieces.filter { p -> p.id !in gone && used.any { p.id in it.ids } }
        if (back.isEmpty()) return out
        fun place(p: Piece) = Shapes.clearMask(p.shape!!.mask, null, w, h)
        val places = Shapes.union(sheet.pieces.filter { it.id in gone && it.shape != null }.map(::place), sheet.n)
        val own = Shapes.union(back.map { it.shape!!.mask }, sheet.n)
        val keep = Shapes.union(back.map(::place) + used.map { it.mask }, sheet.n)
        for (i in keep.indices) if (places[i] && !own[i]) keep[i] = false
        out.over(photo, Soft(Shapes.softEdge(keep, w, h, 1.0), w, h))
        return out
    }

    /** A blur of what's around, where it isn't cleared yet. */
    private fun standIn(sheet: Sheet, room: Pixels, waiting: List<Piece>): Pixels {
        if (waiting.isEmpty()) return room
        val (w, h) = sheet.work
        val locked = locked(sheet, waiting, emptyList())
        val mask = Shapes.union(waiting.mapNotNull { p -> p.shape?.let { Shapes.clearMask(it.mask, locked, w, h) } }, sheet.n)
        val around = Shapes.bounds(mask, w, h) ?: return room
        room.fill(Shapes.smoothFill(room.resized(w, h).rgba, mask, w, h), Soft(Shapes.softEdge(mask, w, h, 4.0), w, h), around, w, h)
        return room
    }

    /** What must not be touched while these pieces are cleared. [cleared]: away already. */
    private fun locked(sheet: Sheet, pieces: List<Piece>, cleared: List<Piece>): BooleanArray {
        val mine = (pieces + cleared).flatMap { it.members }.toSet()
        return sheet.bits { it.id !in mine && Shapes.isLocked(it.label) }
    }

    // ── Moving things ───────────────────────────────────────────────────────

    /** One Apply changes only so many pieces. */
    private fun Sheet.mayChange(p: Piece): Boolean {
        if (p.changed || changed.size < Shapes.MAX_MOVES) return true
        said = "Up to ${Shapes.MAX_MOVES} pieces at a time. Apply these first, then move more."
        show(this)
        return false
    }

    private fun Sheet.remember(shot: List<Pair<Place, Double>> = snapshot()) { history += shot; if (history.size > UNDOS) history.removeAt(0) }
    private fun Sheet.restore(shot: List<Pair<Place, Double>>) = shot.forEachIndexed { i, (at, turn) -> pieces[i].at = at; pieces[i].turn = turn }

    private fun changed(sheet: Sheet) {
        sheet.said = null
        show(sheet)
        draw(sheet)
        clearSoon(sheet)
    }

    private fun select(sheet: Sheet, p: Piece?) {
        if (p === sheet.selected) return
        sheet.selected = p
        sheet.said = null
        show(sheet)
        draw(sheet)
    }

    /** A finger comes down. Places are 0 to 1 across and down the picture. */
    fun touch(x: Double, y: Double) {
        val sheet = sheet ?: return
        if (sheet.applying != null || across <= 0) return
        val ring = if (_state.value.rotating) sheet.ring() else null
        if (ring != null && ring.isUnder(x * across, y * sheet.down)) {
            // Turning moves the ring a little: the angle is always taken from where it was grabbed.
            sheet.drag = Drag(sheet.snapshot(), x, y, ring, ring.angle(x * across, y * sheet.down), sheet.selected!!.turn)
            return
        }
        val p = sheet.hit(x, y)
        select(sheet, p)
        if (p != null) sheet.drag = Drag(sheet.snapshot(), x, y).apply { dx = x - p.at.x; dy = y - p.at.foot }
    }

    fun move(x: Double, y: Double) {
        val sheet = sheet ?: return
        val d = sheet.drag ?: return
        val p = sheet.selected ?: return
        if (d.ring != null) {
            if (!sheet.mayChange(p)) { sheet.drag = null; return }
            d.moved = true
            p.turn = snapped(d.turn + d.ring.angle(x * across, y * sheet.down) - d.angle)
        } else {
            if (!d.moved) {
                if (hypot((x - d.x) * across, (y - d.y) * sheet.down) < SLOP) return
                if (!sheet.mayChange(p)) { sheet.drag = null; return }
                d.moved = true
            }
            p.at = Shapes.place(p.box, x - d.dx, y - d.dy, sheet.horizon)
        }
        sheet.said = null
        show(sheet)
        draw(sheet)
    }

    fun lift() {
        val sheet = sheet ?: return
        val d = sheet.drag ?: return
        sheet.drag = null
        if (!d.moved) return
        sheet.remember(d.before)
        changed(sheet)
    }

    /** The system took the finger: as if it never came down. */
    fun cancelTouch() {
        val sheet = sheet ?: return
        val d = sheet.drag ?: return
        sheet.drag = null
        if (d.moved) { sheet.restore(d.before); changed(sheet) }
    }

    /** For someone who can't see the picture: pick a piece by its name. */
    fun pick(id: String) { sheet?.let { s -> if (s.applying == null) select(s, s.pieces.find { it.id == id }) } }

    /** And move it a step: -1 to 1 each way; up is further back. */
    fun nudge(id: String, right: Int, down: Int) {
        val sheet = sheet ?: return
        val p = sheet.pieces.find { it.id == id } ?: return
        if (sheet.applying != null) return
        select(sheet, p)
        if (!sheet.mayChange(p)) return
        sheet.remember()
        p.at = Shapes.place(p.box, p.at.x + right * NUDGE, p.at.foot + down * NUDGE, sheet.horizon)
        changed(sheet)
    }

    fun undo() {
        val sheet = sheet ?: return
        if (sheet.applying != null || sheet.drag != null) return
        sheet.restore(sheet.history.removeLastOrNull() ?: return)
        changed(sheet)
    }

    /** The piece under a point, the nearest to the camera first; or, just missing (between thin legs), the one beside it. */
    private fun Sheet.hit(x: Double, y: Double): Piece? {
        val order = pieces.sortedByDescending { it.at.foot }
        for (reach in listOf(0, 8, 16)) for (p in order) for (k in 0 until if (reach == 0) 1 else 12) {
            val t = k / 12.0 * PI * 2
            if (isOn(p, x + cos(t) * reach / across, y + sin(t) * reach / down)) return p
        }
        return null
    }

    private fun Sheet.isOn(p: Piece, x: Double, y: Double): Boolean {
        val turned = p.turned.takeIf { p.turn != 0.0 }
        val from = turned?.at ?: p.from
        // Back to where it was drawn.
        val bx = (x - p.at.x) * from.scale / p.at.scale + from.x
        val by = (y - p.at.foot) * from.scale / p.at.scale + from.foot
        if (bx < 0 || by < 0 || bx >= 1 || by >= 1) return false
        if (turned == null) return (p.shape?.mask ?: p.own)[(by * work.height).toInt() * work.width + (bx * work.width).toInt()]
        val px = (bx * view.width).toInt() - turned.part.x
        val py = (by * view.height).toInt() - turned.part.y
        val image = turned.part.pixels
        return px in 0 until image.width && py in 0 until image.height && image.rgba.u((py * image.width + px) * 4 + 3) > 127
    }

    // ── Turning ─────────────────────────────────────────────────────────────

    private fun Sheet.ring(): ArrangeRing? {
        val p = selected ?: return null
        val model = (p.copy as? Ready)?.model ?: return null
        if (across <= 0) return null
        // By its size in the photo, so the ring keeps still while the piece turns.
        val wide = max((p.box.right - p.box.left) * across, (p.box.bottom - p.box.top) * down) * p.at.scale
        val rx = min(across / 2 - 20, (wide * 0.6).coerceIn(58.0, 150.0))
        val ry = rx * 0.42
        fun inside(n: Double, lo: Double, hi: Double) = max(lo, min(max(lo, hi), n))
        val cx = inside(p.at.x * across, rx + 18, across - rx - 18)
        val cy = inside(p.at.foot * down - ry * 0.5, ry + 18, down - ry - 18)
        val a = model.facing(p.turn) * PI / 180
        return ArrangeRing(cx, cy, rx, ry, cx + rx * sin(a), cy + ry * cos(a))
    }

    private fun ArrangeRing.isUnder(px: Double, py: Double) =
        hypot(px - knobX, py - knobY) <= 28 || abs(hypot((px - x) / acrossRadius, (py - y) / downRadius) - 1) * downRadius < 9

    private fun ArrangeRing.angle(px: Double, py: Double) = atan2((px - x) / acrossRadius, (py - y) / downRadius) * 180 / PI

    /** A turn this small is back to how it was. */
    private fun snapped(deg: Double) = Model3d.wrapped(deg).let { if (abs(it) < TURN_SNAP) 0.0 else it }

    /** Rotate, on the piece that's picked. The first time, its 3D copy has to be made. Pressed again, it's put away. */
    fun rotate() {
        val sheet = sheet ?: return
        val p = sheet.selected ?: return
        if (sheet.applying != null) return
        val ready = p.copy is Ready
        sheet.turning = if (sheet.turning === p && ready) null else p
        if (!ready && p.copy !is Making) {
            if (!sheet.mayChange(p)) return
            p.copy = Making
            scope.launch { copy(sheet, p) }
        }
        sheet.said = null
        show(sheet)
    }

    /** 15 degrees: 1 is to the right. */
    fun turn(steps: Int) { sheet?.selected?.let { turnTo(it.turn + steps * 15) } }

    /** "As it was" */
    fun straighten() = turnTo(0.0)

    private fun turnTo(deg: Double) {
        val sheet = sheet ?: return
        val p = sheet.selected ?: return
        if (sheet.applying != null || p.copy !is Ready || !sheet.mayChange(p)) return
        sheet.remember()
        p.turn = snapped(deg)
        changed(sheet)
    }

    /** Goes on if the editor closes, because it has been paid for: the next visit finds it. */
    private suspend fun copy(sheet: Sheet, p: Piece) {
        var entry: CopyMade? = null
        p.copy = try {
            val shape = shaped(sheet, p)
            entry = sheet.kept.copies.find { it.label == p.label && Shapes.overlap(it.box, p.box) > SAME_PLACE } ?: run {
                val (close, cutout) = withContext(maker) {
                    heavy { full(sheet).let { closeUp(it, p, null, square = true) to closeUp(it, p, shape.soft, square = true) } }
                } ?: throw AreaRuns.unreadable()
                CopyMade(p.label, p.box, scope.async {
                    try {
                        val (picture, model) = api.copyPiece(ArrangedPiece(p.label, p.loaded, p.cut), close, cutout)
                        val jpeg = withContext(maker) { heavy { images.size(picture)?.let { images.pixels(picture, it) }?.let { images.jpeg(it, 93) } } } ?: throw AreaRuns.unreadable()
                        Result.success(jpeg to model)
                    } catch (e: ApiException) { Result.failure(e) }
                }).also { sheet.kept.copies += it }
            }
            val (picture, file) = entry.made.await().getOrThrow()
            if (!sheet.isOpen) return
            val model = withContext(fitter) { heavy { fitted(sheet, p, shape, file) } } ?: throw ApiException(null, "NO_MATCH", "")
            Ready(model, picture)
        } catch (e: ApiException) {
            sheet.kept.copies = sheet.kept.copies.filter { it !== entry }
            Failed(e.status)
        }
        if (!sheet.isOpen) return
        if (p.copy is Ready && p !== sheet.selected) sheet.said = "${p.name} is ready to turn. Tap it."
        show(sheet)
    }

    /** @return null when the copy doesn't look like the piece */
    private suspend fun fitted(sheet: Sheet, p: Piece, shape: Shape, file: ByteArray): Model3d? {
        val glb = Glb.read(file) ?: return null
        val skin = glb.image?.let { png -> images.size(png)?.let { images.pixels(png, AreaRuns.within(it, SKIN_EDGE)) } }
        val model = Model3d(glb, skin)
        val (w, h) = sheet.work
        val others = sheet.bits { it.id !in p.members }
        val match = model.fit({ width ->
            val high = max(1, rounded(width.toDouble() * sheet.size.height / sheet.size.width))
            val photo = sheet.photo!!.resized(width, high)
            Model3d.Seen(width, high, photo.rgba, BooleanArray(width * high) { shape.soft.at((it % width + 0.5) / width, (it / width + 0.5) / high) > 127 }, BooleanArray(width * high) { others[(it / width * h / high) * w + it % width * w / width] })
        }, p.box, sheet.horizon) { yield() }
        return model.takeIf { match >= Model3d.MIN_MATCH }
    }

    // ── Clearing where they stood ───────────────────────────────────────────

    /** A piece just put down may be picked up again: a moment before paying to clear its place. */
    private fun clearSoon(sheet: Sheet) {
        sheet.clearSoon?.cancel()
        if (sheet.waiting.isEmpty() || sheet.clearing != null) return
        sheet.clearSoon = scope.launch { delay(CLEAR_DELAY_MS); clearNow(sheet) }
    }

    /** Every place that needs it. One request at a time; what's moved meanwhile goes in the next. @return what went wrong */
    private fun clearNow(sheet: Sheet): Deferred<ApiException?> = sheet.clearing ?: scope.async {
        sheet.clearFailed = null
        show(sheet)
        val problem = try { clear(sheet); null } catch (e: ApiException) { e }
        sheet.clearing = null
        sheet.clearFailed = problem
        if (sheet.isOpen) {
            show(sheet)
            draw(sheet)
            if (problem == null && sheet.applying == null) clearSoon(sheet)
        }
        problem
    }.also { sheet.clearing = it }

    private suspend fun clear(sheet: Sheet) {
        val pieces = sheet.waiting.ifEmpty { return }
        val away = sheet.changed
        // All of them: one put back needs its own shape, too.
        for (p in sheet.pieces) if (p in away || sheet.kept.layers.any { p.id in it.ids }) shaped(sheet, p)
        val layers = sheet.kept.layers.toList()
        val (w, h) = sheet.work
        class Ask(val room: ByteArray, val locked: BooleanArray, val asked: BooleanArray, val photo: ByteArray, val marked: ByteArray)
        val size = Shapes.editSize(sheet.size.width, sheet.size.height)
        val ask = withContext(maker) {
            heavy {
                val locked = locked(sheet, pieces, away - pieces.toSet())
                val before = if (layers.isEmpty()) null else Shapes.union(layers.map { it.mask }, sheet.n)
                val asked = Shapes.union(pieces.map { Shapes.clearMask(it.shape!!.mask, locked, w, h, before) }, sheet.n)
                // The room as it is now, without what's been cleared already.
                val room = room(sheet, layers, away.map { it.id }.toSet(), size)
                val work = room.resized(w, h).rgba
                val photo = jpeg(room, 95)
                room.tint(Soft(ByteArray(sheet.n) { if (asked[it]) 130.toByte() else 0 }, w, h), RED)
                Ask(work, locked, asked, photo, jpeg(room, 95))
            }
        } ?: throw AreaRuns.unreadable()
        val answer = api.clearRoom(size, ask.photo, ask.marked, pieces.map { ArrangedPiece(it.label, it.loaded) })
        sheet.kept.layers += withContext(maker) {
            heavy {
                val whole = images.size(answer)?.let { images.pixels(answer, it) } ?: return@heavy null
                val made = whole.resized(w, h).rgba
                val mask = Shapes.clearedArea(ask.room, made, ask.asked, ask.locked, w, h)
                Layer(pieces.map { it.id }, mask, jpeg(whole, 95), PixelSize(whole.width, whole.height), Soft(Shapes.softEdge(mask, w, h, 2.0), w, h), Shapes.bounds(mask, w, h)!!, Shapes.colorDrift(ask.room, made, mask, w, h))
            }
        } ?: throw AreaRuns.unreadable()
    }

    private fun jpeg(pixels: Pixels, quality: Int) = images.jpeg(pixels, quality) ?: throw AreaRuns.unreadable()
    private fun full(sheet: Sheet) = images.pixels(sheet.bytes, sheet.size) ?: throw AreaRuns.unreadable()

    /** The piece close up, with a little of the room around it; with [alone], just the piece on white. */
    private fun closeUp(full: Pixels, p: Piece, alone: Soft?, square: Boolean): ByteArray {
        val w = full.width.toDouble()
        val h = full.height.toDouble()
        val pad = w * 0.014
        var x0 = p.box.left * w - pad
        var y0 = p.box.top * h - pad
        var x1 = p.box.right * w + pad
        var y1 = p.box.bottom * h + pad
        if (square) {
            val s = max(x1 - x0, y1 - y0) / 2
            val cx = (x0 + x1) / 2
            val cy = (y0 + y1) / 2
            x0 = cx - s; y0 = cy - s; x1 = cx + s; y1 = cy + s
        } else { x0 = max(0.0, x0); y0 = max(0.0, y0); x1 = min(w, x1); y1 = min(h, y1) }
        val k = CLOSE_EDGE / max(x1 - x0, y1 - y0)
        val from = if (k < 1) full.resized(max(1, rounded(w * k)), max(1, rounded(h * k))) else full
        val out = Pixels(max(1, rounded((x1 - x0) * k)), max(1, rounded((y1 - y0) * k)), ByteArray(max(1, rounded((x1 - x0) * k)) * max(1, rounded((y1 - y0) * k)) * 4) { -1 })
        val color = DoubleArray(3)
        for (y in 0 until out.height) for (x in 0 until out.width) {
            val fx = (x0 + (x + 0.5) / k) / w
            val fy = (y0 + (y + 0.5) / k) / h
            if (fx < 0 || fy < 0 || fx > 1 || fy > 1) continue
            val a = if (alone == null) 1.0 else alone.at(fx, fy) / 255
            if (a == 0.0) continue
            from.sample(fx, fy, color)
            val o = (y * out.width + x) * 4
            for (c in 0..2) out.rgba[o + c] = rounded(255 * (1 - a) + color[c] * a).toByte()
        }
        return jpeg(out, 95)
    }

    // ── Apply ───────────────────────────────────────────────────────────────

    /** Two versions of the new layout, for one premium token. */
    fun apply() {
        val sheet = sheet ?: return
        if (!_state.value.canApply || redesign.state.value.busy) return
        if (premiumLeft() < 1) { sheet.said = OUT_OF_TOKENS.takeUnless { onOut() }; return show(sheet) }
        sheet.clearSoon?.cancel()
        sheet.drag = null
        sheet.said = null
        fun step(text: String?) { sheet.applying = text; show(sheet) }
        step(if (sheet.waiting.isNotEmpty()) "Clearing the old spot first…" else MAKING)
        redesign.arranging(true)
        applying = scope.launch {
            var sent = false
            var came = false
            try {
                while (sheet.waiting.isNotEmpty()) clearNow(sheet).await()?.let { throw it }
                step(MAKING)
                val job = job(sheet)
                sent = true
                val answers = api.arrangeRoom(job.size, job.room, job.guide, job.pieces)
                came = true
                // The fuller one last: that's the one shown.
                val made = withContext(maker) { heavy { put(sheet, job, answers) } }?.sortedBy { it.second }.orEmpty()
                if (made.isEmpty()) throw AreaRuns.unreadable()
                val names = sheet.changed.map { it.sentence }
                val what = if (names.size < 2) names.joinToString("") else "${names.dropLast(1).joinToString(", ")} and ${names.last()}"
                val copies = job.copies
                val added = redesign.addArranged(sheet.picture.id, made.map { it.first }, "Rearranged: $what") { pictures ->
                    if (made.last().second < 0.25) "A piece may be missing from these. Check them, and try again from the version before if so."
                    else if (pictures.size > 1) "Two versions made: this is ${pictures.last().label}. ${pictures[pictures.size - 2].label} is the other one." else null
                } ?: throw AreaRuns.unreadable()
                // The pieces are the same ones: no paying again to rotate them there.
                added.forEach { keep(it.id).copies = copies }
                drop()
            } catch (e: ApiException) {
                sheet.said = when {
                    e.status == 429 || e.status == 403 -> e.message
                    e.status == 402 -> OUT_OF_TOKENS.takeUnless { onOut() }
                    came -> "The new versions couldn’t be put together. Please try again."
                    // No answer: the server may have finished without us.
                    sent && e.isOffline -> "The connection was lost, so a token may have been used. Your layout is still here: try Apply again."
                    else -> "That didn’t work, and no token was used. Your layout is still here: try Apply again."
                }
            } finally {
                redesign.arranging(false)
                step(null)
                if (sent) redesign.spent()
            }
        }
    }

    private class Target(val box: Bounds, val shape: BooleanArray)
    private class Request(val size: PixelSize, val room: ByteArray, val guide: ByteArray, val pieces: List<ArrangedPiece>, val gone: Set<String>, val targets: List<Target>, val copies: List<CopyMade>)

    /** What to send, once every old place is clear. */
    private suspend fun job(sheet: Sheet): Request {
        val pieces = sheet.changed
        val gone = pieces.map { it.id }.toSet()
        for (p in sheet.pieces) shaped(sheet, p)
        val size = Shapes.editSize(sheet.size.width, sheet.size.height)
        val (w, h) = sheet.work
        // A 3D copy is only ever drawn there.
        val solid = withContext(drawer) {
            heavy { pieces.filter { it.turn != 0.0 }.associateWith { p -> (p.copy as Ready).model.run { draw(size, p.at, p.turn, fine = true) to draw(sheet.work, p.at, p.turn, fine = true) } } }
        } ?: throw AreaRuns.unreadable()
        return withContext(maker) {
            heavy {
                val clean = room(sheet, sheet.kept.layers, gone, size)
                val guide = clean.copy()
                val photo = images.pixels(sheet.bytes, size) ?: throw AreaRuns.unreadable()
                // Back to front, what hasn't moved over what's behind it: a 3D copy is solid, and would hide it.
                val farthest = pieces.minOf { it.at.foot }
                for (p in sheet.pieces.filter { it in pieces || it.at.foot > farthest }.sortedBy { it.at.foot }) {
                    solid[p]?.let { guide.over(it.first) } ?: guide.piece(photo, p.shape!!.soft, p.box, p.at, if (p in pieces) 0.65 else 1.0)
                }
                val line = max(3, rounded(size.width * 0.0033))
                val targets = pieces.mapIndexed { i, p ->
                    val turned = solid[p]?.second
                    val b = Shapes.clipped(turned?.let { boxOf(it, sheet.work) } ?: Shapes.targetBox(p.box, p.at))
                    // A 3D copy shows its place by itself.
                    if (turned == null) {
                        val edge = line.toDouble()
                        guide.frame(max(edge, b.left * size.width), max(edge, b.top * size.height), min(size.width - edge, b.right * size.width), min(size.height - edge, b.bottom * size.height), line, GUIDE[i])
                    }
                    val mid = (p.box.left + p.box.right) / 2
                    val shape = BooleanArray(sheet.n) { k ->
                        val x = k % w
                        val y = k / w
                        if (turned != null) {
                            val px = x - turned.x
                            val py = y - turned.y
                            px in 0 until turned.pixels.width && py in 0 until turned.pixels.height && turned.pixels.rgba.u((py * turned.pixels.width + px) * 4 + 3) > 127
                        } else {
                            val fx = ((x + 0.5) / w - p.at.x) / p.at.scale + mid
                            val fy = ((y + 0.5) / h - p.at.foot) / p.at.scale + p.box.bottom
                            fx >= 0 && fy >= 0 && fx < 1 && fy < 1 && p.shape!!.soft.at(fx, fy) > 127
                        }
                    }
                    Target(Bounds(rounded(b.left * w), rounded(b.top * h), rounded(b.right * w), rounded(b.bottom * h)), shape)
                }
                val full = full(sheet)
                Request(
                    size, jpeg(clean, 95), jpeg(guide, 92),
                    pieces.map { p -> ArrangedPiece(p.label, p.loaded, p.cut, closeUp(full, p, null, square = false), if (p.turn != 0.0) (p.copy as Ready).picture else null) },
                    gone, targets,
                    sheet.kept.copies.map { c -> sheet.pieces.find { it.label == c.label && Shapes.overlap(c.box, it.box) > SAME_PLACE }?.let { CopyMade(c.label, Shapes.clipped(placed(it)), c.made) } ?: c },
                )
            }
        } ?: throw AreaRuns.unreadable()
    }

    /** The model's pictures, put back into the photo: only the pieces are taken from them. @return each, and how much of its emptiest target was filled */
    private fun put(sheet: Sheet, job: Request, answers: List<ByteArray>): List<Pair<ByteArray, Double>> {
        val (w, h) = sheet.work
        val room = room(sheet, sheet.kept.layers, job.gone, sheet.size)
        val small = room.resized(w, h).rgba
        return answers.mapNotNull { answer ->
            val whole = images.size(answer)?.let { images.pixels(answer, it) } ?: return@mapNotNull null
            val made = whole.resized(w, h).rgba
            val drawn = job.targets.map { Shapes.drawnArea(small, made, it.box, w, h, it.shape) }
            val mask = Shapes.union(drawn.map { it.mask }, sheet.n)
            val out = room.copy()
            Shapes.bounds(mask, w, h)?.let { out.blend(whole, Soft(Shapes.softEdge(mask, w, h, 3.0), w, h), it, Shapes.colorDrift(small, made, mask, w, h), w, h) }
            jpeg(out, 95) to drawn.minOf { it.share }
        }
    }

    internal companion object {
        const val VIEW_EDGE = 1280
        const val WORK_WIDTH = 1000
        const val CLOSE_EDGE = 1024.0
        const val SKIN_EDGE = 1024
        const val EDGE = 0.008
        const val SLOP = 5.0
        const val NUDGE = 0.05
        const val UNDOS = 50
        const val KEPT = 6
        const val CLEAR_DELAY_MS = 700L
        /** Degrees. */
        const val TURN_SNAP = 4.0
        /** A 3D copy made on one version is the same piece on the next if its place is this much the same. */
        const val SAME_PLACE = 0.5
        const val MAKING = "Making two versions. About 40 seconds."
        const val OUT_OF_TOKENS = "You’re out of premium tokens."
        val ACCENT = intArrayOf(0x1e, 0x6b, 0xff)
        val RED = doubleArrayOf(255.0, 0.0, 60.0)
        /** The guide's rectangles, in the order the server names them: blue, red, yellow. */
        val GUIDE = listOf(doubleArrayOf(30.0, 144.0, 255.0), doubleArrayOf(255.0, 45.0, 85.0), doubleArrayOf(255.0, 214.0, 10.0))
        val softShadow by lazy(LazyThreadSafetyMode.NONE) {
            val n = 96
            Pixels(n, n, ByteArray(n * n * 4) { i ->
                if (i % 4 != 3) 0 else {
                    val r = hypot(i / 4 % n + 0.5 - n / 2, i / 4 / n + 0.5 - n / 2) / (n / 2)
                    (0.32 * 255 * ((1 - r) / 0.7).coerceIn(0.0, 1.0)).toInt().toByte()
                }
            })
        }
    }
}
