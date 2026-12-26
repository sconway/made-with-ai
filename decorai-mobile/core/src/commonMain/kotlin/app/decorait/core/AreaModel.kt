package app.decorait.core

import app.decorait.core.area.AreaEdit
import app.decorait.core.area.AreaRuns
import app.decorait.core.area.AreaWords
import app.decorait.core.area.ExactWall
import app.decorait.core.area.FitSurface
import app.decorait.core.area.Mask
import app.decorait.core.area.Outliner
import app.decorait.core.area.Segment
import app.decorait.core.area.Segments
import app.decorait.core.area.Spot
import app.decorait.core.area.Stroke
import app.decorait.core.area.u
import app.decorait.core.auth.Session
import app.decorait.core.design.PaintColor
import app.decorait.core.design.Palettes
import app.decorait.core.design.PixelSize
import app.decorait.core.image.ImageTools
import app.decorait.core.image.Pixels
import app.decorait.core.image.heavy
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.JobRequest
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.hypot

/** [points]: how wide it is on the screen. */
enum class Brush(val points: Int, val label: String) { SMALL(24, "Small brush"), MEDIUM(48, "Medium brush"), LARGE(96, "Large brush") }

/** Something outlined in the picture, to pick by name. */
data class AreaThing(val id: String, val name: String, val selected: Boolean)

enum class AreaPanel { NONE, CHANGE, PAINT }

data class AreaState(
    /** On the screen. Out of it while a change is being made, and back if that fails. */
    val open: Boolean = false,
    val picture: Picture? = null,
    /** From the Quick Edit screen, so its Premium switch counts. */
    val fromQuickEdit: Boolean = false,
    /** The picture's; 0 until it has been read. */
    val width: Int = 0,
    val height: Int = 0,
    val hint: String = "",
    /** Taps still being worked on. */
    val taps: List<Spot> = emptyList(),
    /** What's selected, tinted: laid over the picture. Its colors are multiplied by how see-through they are. */
    val overlay: Pixels? = null,
    /** The chosen paint, laid over the picture instead of [overlay]. */
    val preview: Pixels? = null,
    /** Strokes that aren't in [overlay] yet. */
    val live: List<Stroke> = emptyList(),
    /** "Sofa and wall"; null when nothing is selected. */
    val selected: String? = null,
    val canUndo: Boolean = false,
    /** For screen readers, which can't tap the picture. */
    val things: List<AreaThing> = emptyList(),
    val brush: Brush = Brush.MEDIUM,
    val erasing: Boolean = false,
    val panel: AreaPanel = AreaPanel.NONE,
    /** "How should it change?" */
    val words: String = "",
    /** As typed. */
    val hex: String = "",
    /** The color chosen: "#3E5245". */
    val color: String? = null,
    val colorName: String = "",
    val note: String = "",
    val paintLabel: String = "Paint",
    /** Paint was pressed and is waiting for the edges: nothing may change but Cancel. */
    val painting: Boolean = false,
) {
    val hasSelection get() = selected != null
    val canErase get() = hasSelection && !painting
    val canChange get() = hasSelection && words.isNotBlank() && !painting
    val canPaint get() = hasSelection && color != null && !painting
}

/** Picking out one part of a picture to remove, change or paint. Drawn by both apps. */
class AreaModel internal constructor(
    private val scope: CoroutineScope,
    worker: CoroutineDispatcher,
    private val session: StateFlow<Session?>,
    private val api: Api,
    private val images: ImageTools,
    private val redesign: RedesignModel,
    private val outliner: Outliner,
) {
    /** What's on the screen never waits for a wall being fitted. */
    private val drawer = worker.limitedParallelism(1)
    private val fitter = worker.limitedParallelism(1)
    private val _state = MutableStateFlow(AreaState())
    val state: StateFlow<AreaState> = _state.asStateFlow()

    /** Part of the selection, in the order it was made. */
    private sealed interface Mark
    private class Brushed(val stroke: Stroke) : Mark
    private class Thing(val id: String, val label: String, val mask: Mask) : Mark

    private enum class Outlining { LOADING, READY, NONE, FAILED, SIGN_IN }
    private class Tap(val at: Spot) { var waiting = false }

    /** The picture open now. Dropped as a whole when another opens. */
    private inner class Sheet(val picture: Picture, val bytes: ByteArray, val size: PixelSize) {
        val view = AreaRuns.within(size, VIEW_EDGE)
        var marks = listOf<Mark>()
        var drawn = emptySet<Mark>()
        var current: Stroke? = null
        /** The picture's width on the screen, while a finger is down. */
        var across = 1.0
        val taps = mutableListOf<Tap>()
        val tapping = Mutex()
        var outlining = Outlining.LOADING
        /** Better ones are on their way. */
        var pending = false
        var found = Found(emptyList())
        val jobs = mutableListOf<Job>()
        /** Marks being drawn again from better outlines. */
        var refreshing: Job? = null
        val small by lazy(LazyThreadSafetyMode.NONE) { images.pixels(bytes, view) }
        private var whole: Pixels? = null
        fun pixels() = whole ?: (images.pixels(bytes, size) ?: throw AreaRuns.unreadable()).also { whole = it }
        val tapOnly get() = marks.isNotEmpty() && marks.all { it is Thing }
        val labels get() = marks.filterIsInstance<Thing>().map { it.label }
        val brushed get() = marks.any { it is Brushed && !it.stroke.erase }
    }

    /** One set of outlines, and the masks made from them. */
    private inner class Found(val all: List<Segment>) {
        val masks = mutableMapOf<String, Deferred<Mask?>>()
        var everything: BooleanArray? = null
        var furniture: BooleanArray? = null
        var things: BooleanArray? = null
    }

    /** The exact wall for one selection. */
    private class Fit(val pictureId: String, val masks: List<Mask>) {
        enum class Status { LOADING, READY, FAILED }
        var status = Status.LOADING
        var wall: ExactWall? = null
        var message = FIT_FAILED
        var again = false
        lateinit var job: Job
    }

    private var sheet: Sheet? = null
    private var opening: Job? = null
    private val fits = mutableListOf<Fit>()
    private var fitSoon: Job? = null
    private var waitingPaint: Job? = null
    private var status: String? = null
    private var statusJob: Job? = null
    private var drawing = false
    private var dirty = false

    init {
        redesign.onArea = { run ->
            when (run) {
                // Kept, for coming back if it fails.
                RedesignModel.AreaRun.STARTED -> if (sheet != null) _state.update { it.copy(open = false) }
                RedesignModel.AreaRun.FAILED -> if (sheet != null) _state.update { it.copy(open = true) }
                RedesignModel.AreaRun.OVER -> drop()
            }
        }
        redesign.areaIsOpen = { _state.value.open }
        scope.launch {
            var was = session.value?.userId
            session.collect { s ->
                if (s?.userId != was) { outliner.forget(); fits.clear(); if (was != null) drop() }
                was = s?.userId
                // Signed in from here: now a tap can do more.
                sheet?.takeIf { s != null && it.outlining == Outlining.SIGN_IN && !it.pending }?.let { it.outlining = Outlining.LOADING; outline(it) }
            }
        }
    }

    // ── Opening ─────────────────────────────────────────────────────────────

    /** The photo on the Quick Edit screen, or the version on show. */
    fun open() {
        val s = redesign.state.value
        val quick = s.step == RedesignStep.QUICK_EDIT
        val picture = (if (quick) s.photo else s.shown) ?: return
        if (s.busy) return
        close()
        redesign.clearProblem()
        _state.value = AreaState(open = true, picture = picture, fromQuickEdit = quick, hint = "Opening…", brush = _state.value.brush)
        opening = scope.launch {
            val bytes = redesign.bytes(picture.id)
            val size = bytes?.let { withContext(drawer) { images.size(it) } }
            if (bytes == null || size == null) return@launch _state.update { it.copy(hint = "That picture didn’t open. Go back and try again.") }
            val sheet = Sheet(picture, bytes, AreaRuns.workSize(size)).also { sheet = it }
            _state.update { it.copy(width = size.width, height = size.height) }
            say()
            outline(sheet)
        }
    }

    /** Done, or Back. The selection goes with it. */
    fun close() {
        drop()
        redesign.clearProblem()
    }

    private fun drop() {
        opening?.cancel()
        sheet?.jobs?.forEach { it.cancel() }
        sheet = null
        fitSoon?.cancel()
        waitingPaint?.cancel()
        statusJob?.cancel()
        status = null
        _state.update { AreaState(brush = it.brush) }
    }

    private fun Sheet.launch(block: suspend CoroutineScope.() -> Unit) = scope.launch(block = block).also { jobs += it }
    private val Sheet.isOpen get() = sheet === this

    // ── The outlines ────────────────────────────────────────────────────────

    private fun outline(sheet: Sheet) {
        val id = sheet.picture.id
        val kept = outliner.known(id, Outliner.THINGS)?.let { things -> outliner.known(id, Outliner.SURFACES)?.plus(things) }
        if (kept != null) return show(sheet, kept)
        if (session.value == null) { sheet.outlining = Outlining.SIGN_IN; return say() }
        sheet.pending = true
        say()
        sheet.launch {
            try {
                val picture = outliner.small(sheet.bytes, sheet.size)
                val surfaces = outliner.find(id, Outliner.SURFACES, picture)
                show(sheet, surfaces)
                val things = try { outliner.find(id, Outliner.THINGS, picture) } catch (_: ApiException) { null } // walls still work
                if (things != null) show(sheet, surfaces + things)
            } catch (e: ApiException) {
                sheet.outlining = if (e.status == 401) Outlining.SIGN_IN else Outlining.FAILED
            } finally {
                sheet.pending = false
            }
            // Taps still waiting won't get any: they select nothing.
            sheet.taps.removeAll { it.waiting }
            say()
        }
    }

    private fun show(sheet: Sheet, raw: List<Segment>) {
        val found = Found(Segments.prepared(raw))
        sheet.found = found
        sheet.outlining = if (found.all.isEmpty()) Outlining.NONE else Outlining.READY
        say()
        if (found.all.isEmpty()) return
        sheet.taps.filter { it.waiting }.forEach { it.waiting = false; tap(sheet, it) }
        // What's selected follows: a wall with the doors now cut out.
        val before = sheet.refreshing
        sheet.refreshing = sheet.launch {
            before?.join()
            sheet.tapping.withLock {
                for (mark in sheet.marks.filterIsInstance<Thing>()) {
                    val better = found.all.find { it.id == mark.id }?.let { mask(sheet, found, it).await() } ?: continue
                    if (better !== mark.mask) sheet.marks = sheet.marks.map { if (it === mark) Thing(mark.id, mark.label, better) else it }
                }
                changed(sheet, byHand = false)
            }
        }
        // The walls take a moment to fit: done while nobody is tapping.
        sheet.launch {
            sheet.refreshing?.join()
            for (s in found.all) if (sheet.found === found && Segments.isSurface(s.label) && !s.group) mask(sheet, found, s).await()
        }
    }

    /** An outline as a mask, made once. null when its picture can't be read. */
    private fun mask(sheet: Sheet, found: Found, s: Segment): Deferred<Mask?> = found.masks.getOrPut(s.id) {
        val parts = (s.members.ifEmpty { s.cut } + if (Segments.isSurface(s.label) && !s.group) openings(found, s).map { it.id } else emptyList())
            .distinct().mapNotNull { id -> found.all.find { it.id == id } }.associate { it.id to mask(sheet, found, it) }
        scope.async(start = CoroutineStart.DEFAULT) {
            val made = parts.mapValues { it.value.await() }
            withContext(fitter) { heavy { mask(sheet, found, s, made) } }
        }.also { sheet.jobs += it }
    }

    /** Windows, doors and frames on this wall: cut out of it, or beside it. Not one that is most of it. */
    private fun openings(found: Found, wall: Segment) = found.all.filter { t ->
        !t.group && t.png != null && Segments.isOpening(t.label) &&
            (t.id in wall.cut || (t.fits(wall) && t.bits.indices.none { t.bits[it] && wall.bits[it] }))
    }

    private fun mask(sheet: Sheet, found: Found, s: Segment, parts: Map<String, Mask?>): Mask? {
        if (s.members.isNotEmpty()) {
            val masks = s.members.mapNotNull { parts[it] }
            val first = masks.maxByOrNull { it.width } ?: return null
            return Mask(first.width, first.height).also { all -> masks.forEach { all.add(it.at(all.width, all.height)) } }
        }
        val png = s.png ?: return null
        if (!Segments.isSurface(s.label)) return images.size(png)?.let { outline(png, it) }
        val size = sheet.size
        val own = outline(png, size) ?: return null
        val n = own.alpha.size
        s.cut.forEach { id -> parts[id]?.let { own.take(it.at(size.width, size.height)) } }
        for (i in 0 until n) own.alpha[i] = if (own.alpha.u(i) >= 128) -1 else 0
        val blocked = (found.everything ?: outlined(found, size) { true }.also { found.everything = it }).copyOf()
        val furniture = found.furniture ?: outlined(found, size) { Segments.isFurniture(it.label) }.also { found.furniture = it }
        val objects = (found.things ?: outlined(found, size) { !Segments.isSurface(it.label) }.also { found.things = it }).copyOf()
        for (o in openings(found, s)) {
            val shape = parts[o.id]?.at(size.width, size.height)?.let { m -> FitSurface.squareOpening(BooleanArray(n) { m.alpha.u(it) >= 128 }, size.width, size.height) } ?: continue
            for (i in 0 until n) if (shape[i]) { own.alpha[i] = 0; blocked[i] = true; objects[i] = true }
        }
        // If the photo can't be read at this size, the model's own edge will do.
        return heavy { Mask(size.width, size.height, FitSurface.fit(sheet.pixels().rgba, own.alpha, blocked, furniture, objects, size.width, size.height)) } ?: own
    }

    private fun outline(png: ByteArray, size: PixelSize) = images.pixels(png, size)?.let { p -> Mask(size.width, size.height, ByteArray(size.width * size.height) { p.rgba[it * 4] }) }

    private inline fun outlined(found: Found, size: PixelSize, which: (Segment) -> Boolean): BooleanArray {
        val out = BooleanArray(size.width * size.height)
        for (s in found.all) if (!s.group && s.png != null && which(s)) images.pixels(s.png, size)?.let { p -> for (i in out.indices) if (p.rgba.u(i * 4) > 127) out[i] = true }
        return out
    }

    // ── Fingers ─────────────────────────────────────────────────────────────

    /**
     * A finger comes down. Places are 0 to 1 across and down the picture.
     * @param across how wide the picture is on the screen now, in points (dp)
     */
    fun touch(x: Double, y: Double, across: Double) {
        val sheet = sheet ?: return
        if (_state.value.painting || across <= 0) return
        sheet.across = across
        sheet.current = Stroke(_state.value.erasing, _state.value.brush.points / across, listOf(Spot(x, y)))
        // Drawn from the first move on: a tap leaves no dab.
        if (!sheet.taps(sheet.current!!)) live(sheet)
    }

    fun move(x: Double, y: Double) {
        val sheet = sheet ?: return
        val s = sheet.current ?: return
        sheet.current = Stroke(s.erase, s.size, s.points + Spot(x, y))
        if (!sheet.taps(sheet.current!!)) live(sheet)
    }

    /** A second finger came down: the first was about to move the picture, not to brush. */
    fun cancelTouch() { sheet?.let { it.current = null; live(it) } }

    fun lift() {
        val sheet = sheet ?: return
        val stroke = sheet.current ?: return
        sheet.current = null
        if (sheet.taps(stroke) && stroke.points[0].run { x !in 0.0..1.0 || y !in 0.0..1.0 }) return // beside the picture
        if (sheet.taps(stroke)) return Tap(stroke.points[0]).let { sheet.taps += it; tap(sheet, it) }
        // There's nothing to take away from.
        if (stroke.erase && sheet.marks.isEmpty()) return live(sheet)
        sheet.marks += Brushed(stroke)
        changed(sheet)
    }

    /** A press that barely moved, while there are outlines to pick from. */
    private fun Sheet.taps(s: Stroke): Boolean {
        if (s.erase || (found.all.isEmpty() && !pending)) return false
        val p = s.points[0]
        return s.points.all { hypot((it.x - p.x) * across, (it.y - p.y) * across * size.height / size.width) < TAP_SLOP }
    }

    /** For someone who can't see the picture: select a thing by its name, or let go of it. */
    fun pick(id: String) {
        val sheet = sheet ?: return
        if (_state.value.painting) return
        sheet.launch { sheet.tapping.withLock { sheet.found.all.find { it.id == id }?.let { select(sheet, listOf(it)) } } }
    }

    private fun tap(sheet: Sheet, tap: Tap) {
        say()
        sheet.launch {
            sheet.tapping.withLock {
                if (tap !in sheet.taps) return@launch // cleared meanwhile
                val under = Segments.under(sheet.found.all, tap.at.x, tap.at.y)
                if (under.isEmpty()) {
                    // The furniture may still be coming.
                    if (sheet.pending) tap.waiting = true else { sheet.taps -= tap; say("Nothing’s outlined there, so nothing was selected. Brush over it instead.") }
                    return@launch say()
                }
                try { select(sheet, under) } finally { sheet.taps -= tap; say() }
            }
        }
    }

    private suspend fun select(sheet: Sheet, under: List<Segment>) {
        val found = sheet.found
        val next = Segments.tap(under, sheet.marks.filterIsInstance<Thing>().map { it.id }.toSet())
        val mask = next.add?.let { mask(sheet, found, it).await() }
        sheet.marks = sheet.marks.filterNot { it is Thing && it.id in next.remove } + listOfNotNull(mask?.let { Thing(next.add.id, Segments.name(next.add), it) })
        changed(sheet)
    }

    fun undo() { sheet?.let { if (!_state.value.painting && it.marks.isNotEmpty()) { it.marks = it.marks.dropLast(1); changed(it) } } }

    fun clear() {
        val sheet = sheet ?: return
        if (_state.value.painting) return
        sheet.marks = emptyList()
        sheet.taps.clear()
        changed(sheet)
    }

    fun setBrush(brush: Brush) = _state.update { it.copy(brush = brush) }
    fun setErasing(on: Boolean) = _state.update { it.copy(erasing = on && it.canErase) }

    // ── What's on the screen ────────────────────────────────────────────────

    /** @param byHand an answer to an earlier try is about something else now */
    private fun changed(sheet: Sheet, byHand: Boolean = true) {
        if (!sheet.isOpen) return
        if (byHand) redesign.clearProblem()
        live(sheet)
        draw(sheet)
        if (_state.value.panel == AreaPanel.PAINT) fitSoon(FIT_DELAY_MS)
        say()
    }

    private fun live(sheet: Sheet) {
        if (sheet.isOpen) _state.update { it.copy(live = sheet.marks.filter { m -> m is Brushed && m !in sheet.drawn }.map { m -> (m as Brushed).stroke } + listOfNotNull(sheet.current)) }
    }

    /** The newest selection is always drawn last; ones in between may be skipped. */
    private fun draw(sheet: Sheet) {
        dirty = true
        if (drawing) return
        drawing = true
        scope.launch {
            try {
                while (dirty) {
                    dirty = false
                    val open = this@AreaModel.sheet ?: break
                    val marks = open.marks
                    val s = _state.value
                    val color = s.color.takeIf { s.panel == AreaPanel.PAINT }
                    val wall = fit(open)?.wall
                    val (overlay, preview) = withContext(drawer) {
                        heavy {
                            val mask = selection(marks, open.view)
                            if (mask.isEmpty) null to null else tinted(wall?.mask?.at(mask.width, mask.height) ?: mask) to color?.let { wall?.painted(it)?.let { rgba -> Pixels(wall.width, wall.height, rgba) } ?: painted(open, mask, it) }
                        } ?: (null to null)
                    }
                    if (!open.isOpen) continue
                    open.drawn = marks.toSet()
                    val gone = overlay == null
                    _state.update {
                        it.copy(
                            overlay = overlay, preview = preview, selected = if (gone) null else selected(open), canUndo = open.marks.isNotEmpty(),
                            erasing = it.erasing && !gone, panel = if (gone) AreaPanel.NONE else it.panel,
                        )
                    }
                    live(open)
                    say()
                }
            } finally {
                drawing = false
            }
        }
    }

    private fun selected(sheet: Sheet): String {
        val names = Segments.text(sheet.labels)
        return if (names.isEmpty()) "Brushed area" else if (sheet.brushed) "$names, plus what you brushed" else names
    }

    private fun selection(marks: List<Mark>, size: PixelSize): Mask {
        val out = Mask(size.width, size.height)
        for (m in marks) when (m) { is Brushed -> out.draw(m.stroke); is Thing -> out.add(m.mask.at(size.width, size.height)) }
        return out
    }

    /** The web's tint, with a light line inside its edge and a dark one outside, to be seen on any photo. */
    private fun tinted(mask: Mask): Pixels {
        val w = mask.width
        val h = mask.height
        val out = ByteArray(w * h * 4)
        val a = mask.alpha
        fun put(o: Int, r: Int, g: Int, b: Int, by: Int) { out[o] = (r * by / 255).toByte(); out[o + 1] = (g * by / 255).toByte(); out[o + 2] = (b * by / 255).toByte(); out[o + 3] = by.toByte() }
        for (y in 0 until h) for (x in 0 until w) {
            val i = y * w + x
            val inside = a[i] < 0 // 128 and up
            val edge = (x > 0 && (a[i - 1] < 0) != inside) || (x < w - 1 && (a[i + 1] < 0) != inside) || (y > 0 && (a[i - w] < 0) != inside) || (y < h - 1 && (a[i + w] < 0) != inside) ||
                (x > 1 && (a[i - 2] < 0) != inside) || (x < w - 2 && (a[i + 2] < 0) != inside) || (y > 1 && (a[i - 2 * w] < 0) != inside) || (y < h - 2 && (a[i + 2 * w] < 0) != inside)
            if (edge) { if (inside) put(i * 4, 255, 255, 255, 235) else put(i * 4, 30, 27, 75, 150) } else if (inside) put(i * 4, 99, 102, 241, 115)
        }
        return Pixels(w, h, out)
    }

    private fun painted(sheet: Sheet, mask: Mask, hex: String): Pixels? {
        val rgba = sheet.small?.let { PaintColor.paint(it.rgba, mask.alpha, hex) } ?: return null
        for (i in mask.alpha.indices) if (mask.alpha[i].toInt() == 0) for (c in i * 4..i * 4 + 3) rgba[c] = 0
        return Pixels(mask.width, mask.height, rgba)
    }

    /** The line under the picture, the taps, and the note about paint. */
    private fun say() {
        val sheet = sheet ?: return
        val hint = when {
            _state.value.painting -> "Painting. This can take up to a minute. To change the color, cancel first."
            sheet.taps.any { it.waiting } || (sheet.taps.isNotEmpty() && sheet.found.all.isEmpty()) -> "Finding the walls and furniture… Your tap will select as soon as they’re found."
            sheet.taps.isNotEmpty() -> "Selecting…"
            status != null -> status!!
            else -> when (sheet.outlining) {
                Outlining.LOADING -> "Finding the walls and furniture… Tap now and it selects as soon as they’re found, or brush over anything."
                Outlining.READY -> "Tap anything to select it, or brush over it. Then remove, change or paint it."
                Outlining.SIGN_IN -> "Sign in to select a whole wall or piece with one tap. Until then, brush over all of what you want to change."
                Outlining.NONE, Outlining.FAILED -> "Couldn’t outline this photo, so brush over all of what you want to change."
            }
        }
        val fit = fit(sheet)
        val note = when {
            sheet.labels.isEmpty() -> when {
                sheet.outlining == Outlining.SIGN_IN -> "Only what you’ve marked gets painted. Brush over all of it, or sign in to tap a whole wall."
                sheet.outlining == Outlining.LOADING -> "Only what you’ve marked gets painted. Brush over all of it, or tap again in a moment to select the whole thing."
                else -> "Only what you’ve marked gets painted. Brush over all of it."
            }
            !sheet.tapOnly -> "What you brushed or erased is painted as you marked it."
            session.value == null -> ""
            fit?.status == Fit.Status.READY -> "Edges fitted exactly."
            fit?.status == Fit.Status.FAILED -> fit.message
            _state.value.painting -> "Fitting the edges exactly, about half a minute. Then it’s painted in this color."
            else -> "Fitting the edges exactly, about half a minute. It uses one of today’s free designs. Try colors meanwhile: this preview is approximate until then."
        }
        val picked = sheet.marks.filterIsInstance<Thing>().map { it.id }
        val names = sheet.found.all.map(Segments::name)
        val things = sheet.found.all.mapIndexed { i, s ->
            val number = if (names.count { it == names[i] } > 1) " ${names.take(i + 1).count { it == names[i] }}" else ""
            AreaThing(s.id, names[i] + number, s.id in picked)
        }
        _state.update {
            it.copy(
                hint = hint, note = note, things = things, taps = sheet.taps.map { t -> t.at },
                paintLabel = if (it.painting) it.paintLabel else if (fit?.status == Fit.Status.FAILED && sheet.tapOnly) "Paint as selected" else "Paint",
            )
        }
    }

    /** In the hint's place for a few seconds. */
    private fun say(text: String) {
        statusJob?.cancel()
        status = text
        statusJob = scope.launch { delay(STATUS_MS); status = null; say() }
        say()
    }

    // ── Remove, change ──────────────────────────────────────────────────────

    fun toggle(panel: AreaPanel) {
        val sheet = sheet ?: return
        if (_state.value.painting || (!_state.value.hasSelection && panel != AreaPanel.NONE)) return
        _state.update { it.copy(panel = if (it.panel == panel) AreaPanel.NONE else panel) }
        if (_state.value.panel == AreaPanel.PAINT) {
            fits.removeAll { it.again }
            fitSoon(0)
        }
        say()
        draw(sheet)
    }

    fun setWords(text: String) {
        redesign.clearProblem()
        _state.update { it.copy(words = text.take(MAX_WORDS)) }
    }

    fun remove() = send(JobRequest(redesign.newKey(), photo = "", kind = JobRequest.ERASE))

    fun change() {
        val words = _state.value.words.trim()
        if (!_state.value.canChange) return
        when (val kind = AreaWords.kind(words)) {
            // "Remove this" is the button above, typed.
            AreaWords.Kind.ERASE -> remove()
            else -> send(JobRequest(redesign.newKey(), photo = "", kind = JobRequest.REGION, instruction = words, mode = if (kind == AreaWords.Kind.KEEP) JobRequest.KEEP else JobRequest.CHANGE,
                premium = redesign.state.value.run { if (_state.value.fromQuickEdit) quickEditPremium else premium }))
        }
    }

    private fun send(request: JobRequest) {
        val sheet = sheet ?: return
        if (!_state.value.hasSelection || _state.value.painting || redesign.state.value.busy) return
        if (session.value == null) return redesign.problem("Sign in to make a design.")
        sheet.launch {
            val mask = sheet.tapping.withLock { sheet.marks }.let { marks -> withContext(drawer) { heavy { selection(marks, sheet.size) } } }
            if (mask == null || mask.isEmpty || !sheet.isOpen) return@launch
            redesign.makeArea(request, sheet.picture.id.takeUnless { _state.value.fromQuickEdit }, mask)
        }
    }

    // ── Paint: on this phone, with no model ─────────────────────────────────

    fun pickColor(hex: String) = color(hex, hex.uppercase())
    fun setHex(text: String) = color(text, text.take(7))

    private fun color(hex: String, typed: String) {
        val sheet = sheet ?: return
        if (_state.value.painting) return
        val color = Palettes.normaliseHex(hex)?.uppercase()
        _state.update { it.copy(hex = typed, color = color, colorName = color?.let(PaintColor::name).orEmpty()) }
        draw(sheet)
    }

    /** The exact wall for what's selected, if it has been asked for. */
    private fun fit(sheet: Sheet): Fit? {
        if (!sheet.tapOnly) return null
        val masks = sheet.marks.map { (it as Thing).mask }
        return fits.find { f -> f.pictureId == sheet.picture.id && f.masks.size == masks.size && f.masks.indices.all { f.masks[it] === masks[it] } }
    }

    private fun fitSoon(wait: Long) {
        fitSoon?.cancel()
        val sheet = sheet ?: return
        fitSoon = scope.launch {
            delay(wait)
            // The furniture's outlines are what cuts a wall to shape.
            settled(sheet)
            if (sheet.isOpen && _state.value.panel == AreaPanel.PAINT) { fitted(sheet); say() }
        }
    }

    /** Until the selection is what it will be. */
    private suspend fun settled(sheet: Sheet) {
        withTimeoutOrNull(SETTLE_MS) { while (sheet.pending) delay(100) }
        sheet.refreshing?.join()
        sheet.tapping.withLock { }
    }

    /**
     * An image model repaints the wall in a key color, and its edges are taken
     * from that: any color can then be painted on it here. Goes on if the
     * editor closes, because it has been paid for.
     */
    private fun fitted(sheet: Sheet): Fit? {
        if (session.value == null || !sheet.tapOnly) return null
        fit(sheet)?.let { return it }
        val fit = Fit(sheet.picture.id, sheet.marks.map { (it as Thing).mask })
        fits += fit
        if (fits.size > KEPT) fits.removeAt(0)
        val marks = sheet.marks
        fit.job = scope.launch {
            try {
                val size = sheet.size
                val shape = ExactWall.modelSize(size.width, size.height)
                val ready = withContext(fitter) {
                    heavy {
                        val mask = selection(marks, size)
                        val key = ExactWall.chooseKey(sheet.pixels().rgba)
                        val marked = images.pixels(sheet.bytes, shape)?.let { images.jpeg(AreaEdit.marked(it, mask), 92) }
                        marked?.let { Triple(mask, key, it) }
                    }
                }
                val repaint = ready?.let { (_, key, marked) -> api.paintOutline(marked, "${shape.width}x${shape.height}", key) }
                if (ready != null && repaint != null) fit.wall = withContext(fitter) {
                    heavy { images.pixels(repaint, size)?.let { ExactWall.find(sheet.pixels().rgba, it.rgba, ready.first.alpha, size.width, size.height, ready.second) } }
                }
            } catch (e: ApiException) {
                // Today's free designs are used up: worth saying, and asking again won't help.
                if (e.status == 429) fit.message = e.message
            }
            fit.status = if (fit.wall != null) Fit.Status.READY else Fit.Status.FAILED
            fit.again = fit.wall == null && fit.message == FIT_FAILED
            this@AreaModel.sheet?.takeIf { fit(it) === fit }?.let { say(); draw(it) }
        }
        return fit
    }

    fun paint() {
        val sheet = sheet ?: return
        val hex = _state.value.color ?: return
        if (!_state.value.canPaint || redesign.state.value.busy) return
        redesign.clearProblem()
        fun step(label: String) { _state.update { it.copy(painting = true, paintLabel = label) }; say() }
        step("Painting…")
        waitingPaint = scope.launch {
            try {
                var waited = false
                var fit: Fit?
                do {
                    if (sheet.pending) step("Finishing outline…")
                    settled(sheet)
                    fit = fitted(sheet)
                    if (fit?.status == Fit.Status.LOADING) {
                        waited = true
                        step("Fitting edges…")
                        fit.job.join()
                    }
                    // Better outlines may have come meanwhile: fit those.
                } while (fit(sheet) !== fit)
                // The rough outline is only painted when asked for again: "Paint as selected".
                if (waited && fit?.status == Fit.Status.FAILED) return@launch
                val name = PaintColor.name(hex)
                step(if (name == hex) "Painting it…" else "Painting it ${name.lowercase()}…")
                val marks = sheet.marks
                val picture = withContext(drawer) {
                    heavy {
                        val rgba = fit?.wall?.painted(hex) ?: PaintColor.paint(sheet.pixels().rgba, selection(marks, sheet.size).alpha, hex)
                        rgba?.let { images.jpeg(Pixels(sheet.size.width, sheet.size.height, it), 92) }
                    }
                } ?: return@launch redesign.problem("This phone couldn’t paint that. Close other apps and try again.")
                val what = if (sheet.brushed || sheet.labels.isEmpty()) "" else Segments.text(sheet.labels).replaceFirstChar { it.lowercaseChar() }
                if (redesign.addPainted(sheet.picture.id, picture, hex, name, what)) close()
            } finally {
                _state.update { it.copy(painting = false) }
                say()
            }
        }
    }

    fun cancelPaint() { waitingPaint?.cancel() }

    private companion object {
        const val VIEW_EDGE = 1280
        const val TAP_SLOP = 8.0
        const val MAX_WORDS = 300
        const val KEPT = 3
        const val FIT_DELAY_MS = 1200L
        const val SETTLE_MS = 20_000L
        const val STATUS_MS = 4000L
        const val FIT_FAILED = "The edges couldn’t be fitted exactly, so Paint uses your selection as it is."
    }
}
