package app.decorait.core

import app.decorait.core.image.ImageTools
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.plan.Measure
import app.decorait.core.plan.PlanShape
import app.decorait.core.store.JsonFile
import app.decorait.core.store.writeWhole
import app.decorait.core.wood.AlignTo
import app.decorait.core.wood.WoodAxis
import app.decorait.core.wood.BoardFile
import app.decorait.core.wood.BoardMesh
import app.decorait.core.wood.CutPlan
import app.decorait.core.wood.CutRow
import app.decorait.core.wood.Cuts
import app.decorait.core.wood.Handles
import app.decorait.core.wood.Lumber
import app.decorait.core.wood.Standing
import app.decorait.core.wood.V3
import app.decorait.core.wood.WoodCatalog
import app.decorait.core.wood.WoodEditor
import app.decorait.core.wood.WoodScene
import app.decorait.core.wood.degrees
import app.decorait.core.wood.inches
import app.decorait.core.wood.radians
import app.decorait.core.wood.typedInches
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import okio.FileSystem
import okio.IOException
import okio.Path
import kotlin.math.max
import kotlin.math.roundToInt

data class SavedBuild(val id: String, val name: String, val line: String?)

/** A board by name, for picking it without seeing it. */
data class BoardLine(val id: Int, val name: String, val picked: Boolean)

/** What's picked. For one board, its numbers as they'd be typed: inches, and degrees for the turns. */
data class PickedBoards(
    val count: Int, val title: String,
    val length: String? = null, val width: String? = null, val thickness: String? = null, val standing: Standing? = null,
    val x: String? = null, val y: String? = null, val z: String? = null,
    val turnX: String? = null, val turnY: String? = null, val turnZ: String? = null,
) {
    val one get() = count == 1
}

/** What the graphics chip draws. The same object until something has changed. */
class WoodView internal constructor(
    val mesh: BoardMesh,
    /** For its shader, column by column. */
    val camera: FloatArray,
    /** In points, from the top left of the view. While a finger is down it stays as it was, whatever the view does. */
    val width: Double, val height: Double,
    /** On the workshop's floor, with its lines every inch. */
    val ground: Boolean = true,
)

data class WoodState(
    val signedIn: Boolean = false,

    // ── The list ──
    /** null until it's been read. */
    val saved: List<SavedBuild>? = null,
    val loading: Boolean = false,
    val failed: Boolean = false,
    val openingId: String? = null,
    /** The project being worked on, to go back to. */
    val working: String? = null,

    // ── The editor ──
    val editing: Boolean = false,
    val name: String = "",
    val empty: Boolean = true,
    val unsaved: Boolean = false,
    val canUndo: Boolean = false,
    val canRedo: Boolean = false,
    val canPaste: Boolean = false,
    val handles: Handles = Handles.NONE,
    val snaps: Boolean = true,
    /** Each tap picks one more. */
    val several: Boolean = false,
    val picked: PickedBoards? = null,
    val boards: List<BoardLine> = emptyList(),
    val cuts: List<CutRow> = emptyList(),
    val feet: String = "0.00",

    // ── What to draw: [view], and [over] on top of it in points ──
    val view: WoodView? = null,
    val over: List<PlanShape> = emptyList(),
    /** For a screen reader. */
    val described: String = "",

    /** What to buy and how to cut it, once asked for. */
    val cutPlan: CutPlan? = null,
    val kerf: String = "0.125",
    val stock: String = "96",

    val busy: String? = null,
    val ask: PlanAsk? = null,
    /** Said once; then [WoodModel.heard]. */
    val said: String? = null,
    /** A file to share or save; then [WoodModel.shared]. */
    val file: String? = null,
) {
    val title get() = name.ifEmpty { "Untitled project" }
    val hint get() = if (empty) "Add a board to start" else if (several) "Tap boards to pick them" else "Drag a board to move it · Drag empty space to look around"
    val listTitle get() = if (!signedIn) "Sign in to build in 3D" else if (failed) "Your projects didn’t load" else "No saved projects yet"
    val listText get() = if (!signedIn) "Put boards together and get a cut list. Your projects are kept on your account." else if (failed) "Check your connection and try again." else "Start one here, and use Save to keep it on your account."
}

/** Woodworking: boards in 3D, what to buy for them and how to cut it. Drawn by both apps. */
class WoodModel internal constructor(
    private val scope: CoroutineScope,
    private val worker: CoroutineDispatcher,
    private val account: StateFlow<AccountState>,
    private val api: Api,
    private val images: ImageTools,
    private val words: Words,
    private val fs: FileSystem,
    private val draft: JsonFile<StoredPlan>,
    private val dir: Path,
) {
    private val _state = MutableStateFlow(WoodState())
    val state: StateFlow<WoodState> = _state.asStateFlow()
    private val editor = WoodEditor()
    private var id: String? = null
    private var drawn: Any? = null
    private var listing: Job? = null
    private var keeping: Job? = null
    private var working: Job? = null

    init {
        scope.launch {
            var user: String? = null
            account.collect { a ->
                if (a.email != user) {
                    if (user != null) clear()
                    user = a.email
                    if (a.signedIn) reopen(a.email.orEmpty())
                }
                _state.update { it.copy(signedIn = a.signedIn) }
            }
        }
        show()
    }

    // ── The list ────────────────────────────────────────────────────────────

    /** The list came on screen. */
    fun refresh() {
        if (!account.value.signedIn) return
        listing?.cancel()
        _state.update { it.copy(loading = true, failed = false) }
        listing = scope.launch {
            try {
                val list = api.builds().map { SavedBuild(it.id, it.name.ifBlank { UNTITLED }, words.day(it.updatedAt)) }
                _state.update { it.copy(saved = list, loading = false) }
            } catch (_: ApiException) {
                _state.update { it.copy(loading = false, failed = it.saved == null) }
            }
        }
    }

    fun new(): Unit = leaving { put(null, null, ""); _state.update { it.copy(editing = true) } }

    /** Back to the project that was being worked on. */
    fun carryOn() = _state.update { it.copy(editing = true) }

    fun open(buildId: String): Unit = leaving {
        working?.cancel()
        _state.update { it.copy(openingId = buildId) }
        working = scope.launch {
            try {
                val build = api.build(buildId)
                if (build.state == null || !put(build.state, build.id, build.name)) throw ApiException(null, "BAD_BUILD", "")
                _state.update { it.copy(editing = true, said = "Opened “${it.title}”.") }
            } catch (_: ApiException) {
                say("Couldn’t open that project. Check your connection and try again.")
            } finally {
                _state.update { it.copy(openingId = null) }
            }
        }
    }

    fun delete(buildId: String) {
        val name = _state.value.saved?.find { it.id == buildId }?.name ?: "this project"
        ask(PlanAsk("Delete project", "Delete “$name”? This can’t be undone.", "Delete", destructive = true) {
            scope.launch {
                try {
                    try { api.deleteBuild(buildId) } catch (e: ApiException) { if (e.status != 404) throw e }
                    // Its boards stay, to save again or not.
                    if (id == buildId) { id = null; editor.unsaved = editor.boards.isNotEmpty(); show(); store() }
                    _state.update { s -> s.copy(saved = s.saved?.filter { it.id != buildId }, said = "Project deleted.") }
                } catch (_: ApiException) {
                    say("Couldn’t delete that project. Try again in a moment.")
                }
            }
        })
    }

    /** Out of the editor. The boards stay on this phone. */
    fun close() {
        _state.update { it.copy(editing = false, cutPlan = null, ask = null) }
        store()
        refresh()
    }

    private fun leaving(then: () -> Unit) {
        if (editor.unsaved && editor.boards.isNotEmpty()) ask(PlanAsk("Unsaved changes", "“${_state.value.title}” has changes you haven’t saved. Leave without saving?", "Leave", destructive = true) { then() }) else then()
    }

    private fun put(state: JsonObject?, buildId: String?, name: String): Boolean {
        if (!editor.open(state)) return false
        id = buildId
        _state.update { it.copy(name = if (name == UNTITLED) "" else name, cutPlan = null) }
        show()
        store()
        return true
    }

    // ── Saving ──────────────────────────────────────────────────────────────

    /** Asks for a name the first time. */
    fun save() {
        if (id != null || _state.value.name.isNotEmpty()) return write()
        ask(PlanAsk("Save project", null, "Save", _state.value.title, "Name") { called(it); write() })
    }

    fun rename() = ask(PlanAsk("Name this project", null, "Done", _state.value.title, "Name") {
        val was = _state.value.name
        called(it)
        if (_state.value.name != was) { editor.unsaved = true; show(); store() }
    })

    private fun called(name: String) = _state.update { it.copy(name = name.trim().let { n -> if (n == UNTITLED) "" else n }) }

    private fun write(): Unit = work("Saving…", {
        val name = _state.value.title
        val at = editor.revision
        val state = BoardFile.write(editor.boards)
        // Deleted on another device: kept as a new one.
        id = try { api.saveBuild(id, name, state) } catch (e: ApiException) { if (e.status == 404 && id != null) api.saveBuild(null, name, state) else throw e }
        // Changes made while it was sent are still to be saved.
        if (editor.revision == at && _state.value.title == name) editor.unsaved = false
        say("Project saved.")
        show()
        store()
    }) { ask(PlanAsk("Couldn’t save your project", "Check your connection. It’s still here on this phone.", "Try again") { write() }) }

    /** On this phone, a moment after the last change. */
    private fun store() {
        keeping?.cancel()
        val user = account.value.email ?: return
        val now = StoredPlan(user, id, _state.value.name, editor.unsaved, BoardFile.write(editor.boards))
        val empty = editor.boards.isEmpty() && id == null
        keeping = scope.launch { delay(SETTLE); withContext(worker) { if (empty) draft.delete() else draft.write(now) } }
    }

    private suspend fun reopen(user: String) {
        val last = withContext(worker) { draft.read() }?.takeIf { it.user == user } ?: return
        if (editor.boards.isNotEmpty() || !editor.open(last.state)) return
        id = last.id
        editor.unsaved = last.unsaved
        _state.update { it.copy(name = last.name) }
        show()
    }

    // ── Touches, in the view's points ───────────────────────────────────────

    private var size = 0.0 to 0.0
    private var touched = false
    /** Picking a board makes the panel below grow. The boards mustn't jump under the finger, so it waits. */
    fun size(width: Double, height: Double) { size = width to height; if (!touched) { settle(); show() } }
    private fun settle() { touched = false; editor.size(size.first, size.second) }
    fun press(x: Double, y: Double) { touched = true; editor.press(x, y); show() }
    fun moveTo(x: Double, y: Double) { editor.moveTo(x, y); show() }
    fun lift(x: Double, y: Double) { val changed = editor.lift(x, y); settle(); show(); if (changed) store() }
    /** A second finger came down, or the touch was taken away. */
    fun takeBack() { editor.takeBack(); settle(); show() }
    fun pinch(by: Double, dx: Double, dy: Double) { editor.pinch(by, dx, dy); show() }
    fun zoomIn() { editor.zoom(1.25); show() }
    fun zoomOut() { editor.zoom(0.8); show() }
    fun resetView() { editor.look(); show() }

    // ── Boards ──────────────────────────────────────────────────────────────

    /** What a store sells, by kind. */
    fun lumber(kind: String): List<Lumber> = WoodCatalog.lumber.filter { it.category == kind }
    /** null: a plain one, 24 × 6 × ¾. */
    fun add(type: Lumber?) = edit { add(type); several = false }
    fun undo() = edit { undo() }
    fun redo() = edit { redo() }
    fun clearAll() = ask(PlanAsk("Clear project", "Clear all boards from this project?", "Clear", destructive = true) { edit { clear() }; say("Cleared all boards. Undo brings them back.") })

    fun pick(boardId: Int) { editor.toggle(boardId); show() }
    fun pickAll() { editor.pick(editor.boards.map { it.id }.toSet()); show() }
    fun letGo() { editor.pick(emptySet()); editor.several = false; show() }
    fun several(on: Boolean) { editor.several = on; show() }
    fun snap(on: Boolean) { editor.snaps = on; show() }
    fun handles(which: Handles) { editor.handles = if (editor.handles == which) Handles.NONE else which; show() }

    fun deletePicked() = edit { delete() }
    fun copy() { editor.copy(); show() }
    fun paste() = edit { paste() }
    fun duplicate() = edit { copy(); paste() }
    fun ground() = edit { ground() }
    fun turn(degrees: Double, axis: WoodAxis) = edit { turn(degrees, axis) }
    fun align(axis: WoodAxis, to: AlignTo) = edit { align(axis, to) }
    fun spread(axis: WoodAxis) = edit { spread(axis) }
    fun stand(standing: Standing) = edit { shape(standing = standing) }

    /** As typed; what isn't a size stays as it was. */
    fun resize(length: String?, width: String?, thickness: String?) {
        val now = _state.value.picked ?: return
        fun new(typed: String?, was: String?) = changed(typed, was)?.takeIf { it > 0 }?.coerceIn(LEAST, MOST)
        edit { shape(new(length, now.length), new(width, now.width), new(thickness, now.thickness)) }
    }

    fun place(x: String?, y: String?, z: String?) {
        val now = _state.value.picked ?: return
        val at = editor.only?.at ?: return
        fun new(typed: String?, was: String?) = changed(typed, was)?.coerceIn(-MOST, MOST)
        edit { place(V3(new(x, now.x) ?: at.x, new(y, now.y) ?: at.y, new(z, now.z) ?: at.z)) }
    }

    /** In degrees. */
    fun angle(x: String?, y: String?, z: String?) {
        val now = _state.value.picked ?: return
        val at = editor.only?.angles ?: return
        fun new(typed: String?, was: String?) = changed(typed, was)?.let { radians(it % 360) }
        edit { angle(V3(new(x, now.turnX) ?: at.x, new(y, now.turnY) ?: at.y, new(z, now.turnZ) ?: at.z)) }
    }

    private fun changed(typed: String?, was: String?) = typed?.takeIf { it.trim() != was }?.let(::typedInches)

    /** @param count with the first one. [spacing]: inches from one to the next */
    fun repeat(count: String, spacing: String, axis: WoodAxis) {
        val n = count.trim().toIntOrNull()
        val by = typedInches(spacing)
        when {
            n == null || n < 2 -> say("Enter how many you want in all, 2 or more.")
            by == null || by == 0.0 -> say("Enter the spacing in inches.")
            editor.boards.size + editor.picked.size * (n.coerceAtMost(WoodEditor.MOST_COPIES) - 1) > MOST_BOARDS -> say("That’s more boards than a phone can show. Try fewer copies.")
            else -> edit { repeat(n, by.coerceIn(-MOST, MOST), axis) }
        }
    }

    // ── What to buy ─────────────────────────────────────────────────────────

    fun openCuts() = cut(_state.value.kerf, _state.value.stock)

    /** @param kerf how much the saw takes. [stock]: how long lumber is when it's no size a store keeps */
    fun cut(kerf: String, stock: String) {
        if (editor.boards.isEmpty()) return say("Add boards to the project first.")
        val k = typedInches(kerf)?.takeIf { it in 0.0..2.0 }
        val s = typedInches(stock)?.takeIf { it in 1.0..MOST }
        if (k == null) return say("Enter the saw kerf in inches, such as 0.125.")
        if (s == null) return say("Enter the stock length in inches, such as 96.")
        _state.update { it.copy(kerf = kerf.trim(), stock = stock.trim(), cutPlan = Cuts.plan(editor.boards, k, s)) }
    }
    fun closeCuts() = _state.update { it.copy(cutPlan = null) }

    // ── Files ───────────────────────────────────────────────────────────────

    fun exportCsv() = export("cut-list-${words.fileDay()}.csv") { val boards = editor.boards; withContext(worker) { Cuts.csv(boards).encodeToByteArray() } }

    /** The boards as they're seen now. */
    fun exportPng() = export("woodworking-${words.fileDay()}.png") {
        val boards = editor.boards
        val view = editor.camera
        val by = PICTURE / max(view.width, view.height)
        withContext(worker) { images.png(WoodScene.picture(boards, view, max(1, (view.width * by).roundToInt()), max(1, (view.height * by).roundToInt()))) }
    }

    private fun export(name: String, make: suspend () -> ByteArray?) {
        if (editor.boards.isEmpty()) return say("Nothing to export yet. Add a board first.")
        work("Preparing the file…", {
            val path = make()?.let { withContext(worker) { (dir / name).takeIf { p -> writeWhole(fs, p) { it } }?.toString() } }
            _state.update { if (path == null) it.copy(said = "The file couldn’t be made. This phone may be out of space.") else it.copy(file = path) }
        })
    }

    /** The app has shown the file. */
    fun shared() = _state.update { it.copy(file = null) }

    // ── Asking and saying ───────────────────────────────────────────────────

    fun answer(words: String = "") {
        val ask = _state.value.ask ?: return
        _state.update { it.copy(ask = null) }
        ask.then(words.take(ask.limit))
    }
    fun dismiss() = _state.update { it.copy(ask = null) }
    fun heard() = _state.update { it.copy(said = null) }

    private fun ask(ask: PlanAsk) = _state.update { it.copy(ask = ask) }
    private fun say(words: String) = _state.update { it.copy(said = words) }

    private fun work(saying: String, block: suspend () -> Unit, failed: ((ApiException) -> Unit)? = null) {
        if (_state.value.busy != null) return
        _state.update { it.copy(busy = saying) }
        working = scope.launch {
            var problem: ApiException? = null
            try { block() } catch (e: ApiException) { problem = e } finally { _state.update { it.copy(busy = null) } }
            problem?.let { if (failed != null) failed(it) else say(it.message) }
        }
    }

    // ── What's on the screen ────────────────────────────────────────────────

    private fun edit(how: WoodEditor.() -> Unit) { val was = editor.revision; editor.how(); show(); if (editor.revision != was) store() }

    private fun show() {
        val e = editor
        val now = e.revision to e.picked
        val same = now == drawn
        drawn = now
        val mesh = _state.value.view?.mesh?.takeIf { same } ?: WoodScene.mesh(e.boards, e.picked)
        _state.update {
            val new = if (same) it else it.copy(
                picked = picked(),
                boards = e.boards.mapIndexed { i, b -> BoardLine(b.id, "Board ${i + 1}, ${b.run { "${inches(length)} by ${inches(width)} by ${inches(thickness)}" }}", b.id in e.picked) },
                cuts = Cuts.list(e.boards), feet = Cuts.feet(e.boards), empty = e.boards.isEmpty(),
                described = "Workshop with ${e.boards.size} board${if (e.boards.size == 1) "" else "s"}" + if (e.picked.isEmpty()) "" else ", ${e.picked.size} picked",
            )
            new.copy(
                working = if (e.boards.isEmpty() && id == null) null else it.title,
                unsaved = e.unsaved, canUndo = e.canUndo, canRedo = e.canRedo, canPaste = e.canPaste, handles = e.handles, snaps = e.snaps, several = e.several,
                view = WoodView(mesh, e.camera.matrix(), e.camera.width, e.camera.height), over = WoodScene.handles(e),
            )
        }
    }

    private fun picked(): PickedBoards? {
        val all = editor.chosen
        val b = all.singleOrNull() ?: return if (all.isEmpty()) null else PickedBoards(all.size, "${all.size} boards selected")
        fun place(v: Double) = Measure.fixed(v, 2)
        fun angle(v: Double) = degrees(v).roundToInt().toString()
        return PickedBoards(
            1, Cuts.profile(b.width, b.thickness), typed(b.length), typed(b.width), typed(b.thickness), b.standing,
            place(b.at.x), place(b.at.y), place(b.at.z), angle(b.angles.x), angle(b.angles.y), angle(b.angles.z),
        )
    }

    /** All of it: 28.625, not 28.63. */
    private fun typed(v: Double) = Measure.fixed(v, 4).trimEnd('0').trimEnd('.')

    private fun clear() {
        listing?.cancel()
        working?.cancel()
        keeping?.cancel()
        editor.open(null)
        id = null
        _state.update { WoodState(signedIn = it.signedIn) }
        drawn = null
        show()
    }

    /** Signing out: no project of theirs stays on the phone. */
    internal suspend fun forget() {
        listOf(listing, working, keeping).forEach { it?.cancelAndJoin() }
        clear()
        withContext(worker) { draft.delete(); try { fs.deleteRecursively(dir) } catch (_: IOException) { } }
    }

    private companion object {
        const val UNTITLED = "Untitled project"
        const val SETTLE = 600L
        const val LEAST = 0.0625
        const val MOST = 1200.0
        const val MOST_BOARDS = 1000
        /** The longer side of an exported picture. */
        const val PICTURE = 1800.0
    }
}
