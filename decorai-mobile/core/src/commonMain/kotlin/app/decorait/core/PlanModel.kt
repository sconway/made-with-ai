package app.decorait.core

import app.decorait.core.image.ImageTools
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.fromDataUrl
import app.decorait.core.net.json
import app.decorait.core.plan.DoorKind
import app.decorait.core.plan.Finish
import app.decorait.core.plan.Floor
import app.decorait.core.plan.FloorFinish
import app.decorait.core.plan.FloorScene
import app.decorait.core.plan.WallPaint
import app.decorait.core.plan.Item
import app.decorait.core.plan.Measure
import app.decorait.core.plan.Pick
import app.decorait.core.plan.Placed
import app.decorait.core.plan.Plan
import app.decorait.core.plan.PlanAdvice
import app.decorait.core.plan.PlanCatalog
import app.decorait.core.plan.PlanDrawer
import app.decorait.core.plan.PlanDrawing
import app.decorait.core.plan.PlanEditor
import app.decorait.core.plan.PlanFengShui
import app.decorait.core.plan.PlanFurniture
import app.decorait.core.plan.PlanShape
import app.decorait.core.plan.Person
import app.decorait.core.plan.PlanTool
import app.decorait.core.plan.PlanUnit
import app.decorait.core.plan.Pt
import app.decorait.core.plan.Room
import app.decorait.core.plan.RefImage
import app.decorait.core.plan.RoomGuide
import app.decorait.core.plan.RoomView
import app.decorait.core.plan.SCALE
import app.decorait.core.plan.Snaps
import app.decorait.core.plan.USUAL_WALL
import app.decorait.core.plan.Walker
import app.decorait.core.plan.around
import app.decorait.core.plan.bounds
import app.decorait.core.plan.distance
import app.decorait.core.plan.USUAL_CEILING
import app.decorait.core.plan.doorShape
import app.decorait.core.plan.followRooms
import app.decorait.core.plan.heights
import app.decorait.core.plan.inside
import app.decorait.core.plan.kind
import app.decorait.core.plan.read.Drawing
import app.decorait.core.plan.read.Dxf
import app.decorait.core.plan.read.Pdf
import app.decorait.core.plan.read.Reading
import app.decorait.core.plan.read.Underlay
import app.decorait.core.plan.read.UnreadablePlan
import app.decorait.core.plan.rooms
import app.decorait.core.plan.svg
import app.decorait.core.store.JsonFile
import app.decorait.core.store.writeWhole
import app.decorait.core.wood.Camera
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
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import okio.ByteString.Companion.encodeUtf8
import okio.FileSystem
import okio.IOException
import okio.Path
import kotlin.io.encoding.Base64
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/** The plan on this phone, so closing the app loses nothing. */
@Serializable
internal data class StoredPlan(val user: String, val id: String? = null, val name: String = "", val unsaved: Boolean = false, val state: JsonObject)

/** @param preview a file */
data class SavedPlan(val id: String, val name: String, val line: String?, val preview: String?)

/** Something to ask before going on: a yes or no, or some words when there's a [field]. Then [PlanModel.answer] or [PlanModel.dismiss]. */
class PlanAsk internal constructor(val title: String, val text: String?, val yes: String, /** What's in the text field; null: there isn't one. */ val field: String? = null, val hint: String = "", val limit: Int = 80, val destructive: Boolean = false, /** There's nothing to decide: only [yes]. */ val tells: Boolean = false, internal val then: (String) -> Unit)

/** The floor and wall color picked for a room; null is none. */
class RoomFinish internal constructor(val floor: FloorFinish?, val wall: WallPaint?) {
    val floorLabel get() = "Floor: ${floor?.name ?: "not picked"}"
    val wallLabel get() = "Walls: ${wall?.name ?: "not picked"}"
    val any get() = floor != null || wall != null
}

/** What's picked, and what can be done with it. Sizes are in the plan's units of measure, as they'd be typed. */
data class PickedPart(
    val title: String,
    val width: String? = null, val depth: String? = null, val rotation: String? = null,
    val turns: Boolean = false, /** What moving its hinge to the other side is called; null: it makes no difference to this door. */ val reverse: String? = null, /** It can open to the other side of the wall. */ val inverts: Boolean = false, val stairsDown: Boolean? = null, val isLabel: Boolean = false,
    val copies: Boolean = false, val detaches: Boolean = false,
    /** A picture to trace, from 0 to 1. */
    val opacity: Double? = null, val snapLabel: String? = null,
    /** This phone can't show the picture. */
    val unseen: Boolean = false,
    /** Which one it is, so what's typed for one isn't given to the next. */
    val id: String? = null,
    /** What kind of door it is. */
    val door: DoorKind? = null,
    /** How tall a door or window is, and how far off the floor a window starts, as they'd be typed. */
    val tall: String? = null, val sill: String? = null,
)

/** A room to stand in, in 3D. */
data class WalkRoom(val key: String, val name: String)

/** A floor of the plan. */
data class PlanFloor(val id: String, val name: String, val shown: Boolean)

class PlanTip internal constructor(val name: String, val principle: String, val text: String, /** high, medium or low */ val priority: String)

/** How the furniture stands by feng shui, and a better way when there is one. */
class PlanFeng internal constructor(val score: Int, val summary: String, val tips: List<PlanTip>, val now: PlanDrawing, val better: PlanDrawing?, val betterScore: Int?) {
    /** Said when there's nothing to suggest. */
    val nothing get() = if (tips.isNotEmpty()) null else if (score >= 8) "Your floor plan has good feng shui! No major changes suggested." else summary
}

data class PlanState(
    val signedIn: Boolean = false,
    /** Has a subscription: everything works. Without one, only walls. */
    val full: Boolean = false,

    // ── The list ──
    /** null until it's been read. */
    val saved: List<SavedPlan>? = null,
    val loading: Boolean = false,
    val failed: Boolean = false,
    val openingId: String? = null,
    /** The plan being worked on, to go back to. */
    val working: String? = null,

    // ── The editor ──
    val editing: Boolean = false,
    val name: String = "",
    /** Nothing on this floor. */
    val empty: Boolean = true,
    /** Nothing on any floor. */
    val blank: Boolean = true,
    /** The top one first. */
    val floors: List<PlanFloor> = emptyList(),
    /** A new floor starts with the outside walls of the one it's next to. */
    val copiesOutside: Boolean = true,
    /** The floor below is drawn faintly, or the one above when this is the lowest. */
    val showsUnder: Boolean = true,
    val underLabel: String = "",
    val unsaved: Boolean = false,
    val tool: PlanTool = PlanTool.SELECT,
    val hint: String = "",
    /** With the Door tool: the kind it places. */
    val doorToPlace: DoorKind? = null,
    val canUndo: Boolean = false,
    val canRedo: Boolean = false,
    val canPaste: Boolean = false,
    /** A wall or an opening is begun: "Done" ends it. */
    val drawing: Boolean = false,
    val picked: PickedPart? = null,
    /** The room last tapped: its name, or "Unnamed room". */
    val room: String? = null,
    /** Whoever walks through isn't in that room yet: [PlanModel.standHere]. */
    val canStand: Boolean = false,
    /** Of that room. */
    val finish: RoomFinish? = null,
    /** How each floor looks, by its id: a file, once it's drawn. */
    val floorPictures: Map<String, String> = emptyMap(),
    val grid: Boolean = true,
    val snaps: Boolean = true,
    /** In points on the screen, within [SNAP_REACH]. */
    val snapReach: Int = 14,
    val dimensions: Boolean = true,
    /** In half inches, within [WALLS]. */
    val wall: Int = 9,
    val wallLabel: String = "",
    /** How high this floor's ceiling is, as it'd be typed; empty is [usualCeiling]. */
    val ceiling: String = "",
    val usualCeiling: String = "",
    val unit: PlanUnit = PlanUnit.FEET,

    // ── What to draw: [back], then [base], then [over], all moved by [panX], [panY] and scaled by [zoom] ──
    val back: List<PlanShape> = emptyList(),
    val base: List<PlanShape> = emptyList(),
    val over: List<PlanShape> = emptyList(),
    val zoom: Double = 1.0,
    val panX: Double = 0.0,
    val panY: Double = 0.0,
    /** This floor in 3D, in place of the plan. Touches turn it. */
    val scene: WoodView? = null,
    /** In 3D: all the floors are there, stacked. Picking one shows it by itself. */
    val allFloors: Boolean = false,
    /** There's a room on this floor to walk through. */
    val canWalk: Boolean = false,
    /** On the plan: where someone was walking is marked, and [PlanModel.walk] goes straight there. */
    val marked: Boolean = false,
    /** In 3D: at eye level, inside. Dragging looks around, and a tap on the floor walks there. */
    val walking: Boolean = false,
    /** While walking: this floor's rooms, and which one it is; null in a doorway or outside. */
    val walkRooms: List<WalkRoom> = emptyList(),
    val walkRoom: String? = null,
    /** For a screen reader. */
    val described: String = "",

    /** Saving, opening or working something out. */
    val busy: String? = null,
    val ask: PlanAsk? = null,
    /** Said once; then [PlanModel.heard]. */
    val said: String? = null,
    /** A file to share or save; then [PlanModel.shared]. */
    val file: String? = null,
    val feng: PlanFeng? = null,
    val withDimensions: Boolean = true,
) {
    val title get() = name.ifEmpty { "Untitled layout" }
    val severalFloors get() = floors.size > 1
    /** What the button for floors says: the one on screen, once there are several. */
    val floorLabel get() = if (severalFloors) floors.first { it.shown }.name else "Floors"
    /** The same in 3D, where they can all be on screen. */
    val shownLabel get() = if (allFloors) "All floors" else floorLabel
    val walkLabel get() = walkRooms.find { it.key == walkRoom }?.name ?: "Rooms"
    val ceilingLabel get() = if (severalFloors) "Ceiling height, $floorLabel" else "Ceiling height"
    val zoomLabel get() = "${(zoom * 100).roundToInt()}%"
    val listTitle get() = if (!signedIn) "Sign in to draw floor plans" else if (failed) "Your floor plans didn’t load" else "No saved layouts yet"
    val listText get() = if (!signedIn) "Draw rooms, place furniture and see them in 3D. Your plans are kept on your account." else if (failed) "Check your connection and try again." else "Draw one here, and use Save to keep it on your account."
    fun locked(tool: PlanTool) = !full && tool != PlanTool.WALL && tool != PlanTool.SELECT

    companion object {
        val SNAP_REACH = 4..24
        /** 3 to 12 inches. */
        val WALLS = 6..24
    }
}

/** Drawing floor plans, and keeping them. Drawn by both apps. */
class PlanModel internal constructor(
    private val scope: CoroutineScope,
    private val worker: CoroutineDispatcher,
    private val account: StateFlow<AccountState>,
    /** Offer the plan. false: it isn't on sale here. */
    private val offerPlan: () -> Boolean,
    private val api: Api,
    private val images: ImageTools,
    private val words: Words,
    private val fs: FileSystem,
    private val draft: JsonFile<StoredPlan>,
    private val dir: Path,
) {
    private val _state = MutableStateFlow(PlanState())
    val state: StateFlow<PlanState> = _state.asStateFlow()
    private val editor = PlanEditor()
    private var drawer = PlanDrawer(editor.plan, editor.usualWall, PlanUnit.FEET)
    private var drawn: Any? = null
    private val id get() = editor.kept.id
    private var tapped: Room? = null
    private var began = false
    private var listing: Job? = null
    private var keeping: Job? = null
    private var working: Job? = null
    private var floors: Job? = null
    /** Traced pictures already on this phone, by plan picture. "" can't be shown. */
    private val traced = mutableMapOf<String, String>()
    /** The ones that are lines from a DXF or PDF file. */
    private val lines = mutableMapOf<String, Underlay.Kept?>()
    /** Brings in DXF and PDF files, from [openFile]. */
    val importer: ImportModel = ImportModel(scope, worker, api, images, ::imported)

    init {
        editor.use(PlanTool.WALL)
        scope.launch {
            var user: String? = null
            account.collect { a ->
                if (a.email != user) {
                    if (user != null) clear()
                    user = a.email
                    if (a.signedIn) reopen(a.email.orEmpty())
                }
                _state.update { it.copy(signedIn = a.signedIn, full = a.subscribed) }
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
                val cards = api.plans()
                val list = withContext(worker) { cards.map { c -> SavedPlan(c.id, c.name.ifBlank { UNTITLED }, words.day(c.updatedAt), c.previewUrl?.let { fromDataUrl(it) }?.let { keep("preview-${c.previewUrl.encodeUtf8().sha256().hex().take(24)}.jpg", it) }) } }
                _state.update { it.copy(saved = list, loading = false) }
            } catch (_: ApiException) {
                _state.update { it.copy(loading = false, failed = it.saved == null) }
            }
        }
    }

    /** An empty plan. */
    fun new(): Unit = leaving { put(null, null, "") ; _state.update { it.copy(editing = true) } }

    /** Back to the plan that was being drawn. */
    fun carryOn() = _state.update { it.copy(editing = true) }

    fun open(planId: String): Unit = leaving {
        working?.cancel()
        _state.update { it.copy(openingId = planId) }
        working = scope.launch {
            try {
                val plan = api.plan(planId)
                if (plan.state == null || !put(plan.state, plan.id, plan.name)) throw ApiException(null, "BAD_PLAN", "")
                _state.update { it.copy(editing = true, said = "Layout loaded.") }
            } catch (_: ApiException) {
                say("Couldn’t open that layout. Check your connection and try again.")
            } finally {
                _state.update { it.copy(openingId = null) }
            }
        }
    }

    fun delete(planId: String) = ask(PlanAsk("Delete layout", "Delete this saved layout? This cannot be undone.", "Delete", destructive = true) {
        scope.launch {
            try {
                try { api.deletePlan(planId) } catch (e: ApiException) { if (e.status != 404) throw e }
                if (id == planId) { editor.kept.id = null; editor.unsaved = !editor.plan.blank; show(); store() }
                _state.update { s -> s.copy(saved = s.saved?.filter { it.id != planId }, said = "Layout deleted.") }
            } catch (_: ApiException) {
                say("Couldn’t delete that layout. Try again in a moment.")
            }
        }
    })

    /** Out of the editor. The plan stays on this phone. */
    fun close() {
        finishTyping()
        editor.stopDrawing()
        leave3d()
        unmark()
        show()
        _state.update { it.copy(editing = false, feng = null, ask = null) }
        store()
        refresh()
    }

    private fun leaving(then: () -> Unit) {
        finishTyping()
        if (editor.unsaved && !editor.plan.blank) ask(PlanAsk("Unsaved changes", "“${_state.value.title}” has changes you haven’t saved. Leave without saving?", "Leave", destructive = true) { then() }) else then()
    }

    private fun put(state: JsonObject?, planId: String?, name: String): Boolean {
        if (!editor.open(state, PlanEditor.Kept(planId, name))) return false
        tapped = null
        built = null
        turned = false
        unmark()
        editor.use(if (editor.plan.empty) PlanTool.WALL else PlanTool.SELECT)
        _state.update { it.copy(feng = null) }
        show()
        store()
        return true
    }

    // ── Saving ──────────────────────────────────────────────────────────────

    fun save() {
        finishTyping()
        if (!unlocked("Saving")) return
        ask(PlanAsk("Save layout", null, "Save", _state.value.title, "Name") { name -> saveAs(name.trim().ifEmpty { UNTITLED }) })
    }

    private fun saveAs(name: String): Unit = work("Saving…", {
        val plan = editor.kept
        // A new plan, or a new name: it may be taken.
        val taken = if (plan.id == null || plan.name != name) api.planNamed(name)?.takeIf { it != plan.id } else null
        if (taken != null) ask(PlanAsk("Overwrite layout", "Another layout named “$name” already exists. Overwrite it? The current saved version will be replaced.", "Overwrite", destructive = true) { work("Saving…", { write(taken, name) }) { notSaved(name) } })
        else write(plan.id, name)
    }) { notSaved(name) }

    private fun notSaved(name: String): Unit = ask(PlanAsk("Couldn’t save your layout", "Check your connection. It’s still here on this phone.", "Try again") { saveAs(name) })

    private suspend fun write(over: String?, name: String) {
        val state = editor.plan.save()
        val shown = editor.plan.saveShown()
        val at = editor.revision
        val plan = editor.kept
        val preview = picture(shown, false, PREVIEW, 75)
        plan.id = try { api.savePlan(over, name, state, preview) } catch (e: ApiException) {
            // Deleted since it was opened, on another device say: it's saved as a new one.
            if (over == null || e.status != 404) throw e
            api.savePlan(null, name, state, preview)
        }
        plan.name = name
        // Changes made while it was sent are still to be saved.
        if (editor.revision == at) editor.unsaved = false
        _state.update { it.copy(said = "Layout saved.") }
        show()
        store()
    }

    /** On this phone, a moment after the last change. */
    private fun store() {
        keeping?.cancel()
        val user = account.value.email ?: return
        val now = StoredPlan(user, id, editor.kept.name, editor.unsaved, editor.plan.save())
        val empty = editor.plan.blank && id == null
        keeping = scope.launch { delay(SETTLE); withContext(worker) { if (empty) draft.delete() else draft.write(now) } }
    }

    private suspend fun reopen(user: String) {
        val last = withContext(worker) { draft.read() }?.takeIf { it.user == user } ?: return
        if (!editor.plan.blank || !editor.open(last.state, PlanEditor.Kept(last.id, last.name))) return
        editor.unsaved = last.unsaved
        editor.use(PlanTool.SELECT)
        show()
    }

    // ── Touches, in the view's points ───────────────────────────────────────

    private var view = 0.0 to 0.0
    /** Picking something makes the panel below grow. The plan mustn't jump under the finger, so it waits. */
    fun size(width: Double, height: Double) { view = width to height; if (began3d == null) camera = camera?.let { c -> person?.let { p -> scene?.from(p, width, height) } ?: if (turned) c.copy(width = max(1.0, width), height = max(1.0, height)) else scene?.fit(width, height, c) }; if (!began) { editor.setView(width, height); show() } }
    private fun settle() { began = false; editor.setView(view.first, view.second) }
    /** A room's panel is tall, and opening it moves the plan: not until it's clear there's no second tap, to name the room, on its way. */
    private var waits = false
    private var opening: Job? = null
    private fun open(room: Room) {
        tapped = room
        drawFloors()
        if (_state.value.room != null) return
        waits = true
        opening = scope.launch { delay(SECOND_TAP); waits = false; show() }
    }

    fun press(x: Double, y: Double) { camera?.let { began3d = Triple(it, x, y); lookedFrom = person; tap = true; return }; finishTyping(); opening?.cancel(); began = true; if (hold(x, y)) return; editor.press(x, y); show() }
    fun moveTo(x: Double, y: Double) { if (camera != null) began3d?.let { (c, a, b) -> return if (person != null) lookAround(x - a, y - b) else look(c.orbit(x - a, y - b)) }; held?.let { return drag(it, x, y) }; if (began) { editor.moveTo(x, y); show() } }

    fun lift(x: Double, y: Double) {
        if (camera != null) { moveTo(x, y); if (person != null && began3d != null && tap) goTo(x, y); began3d = null; return }
        if (!began) return
        held?.let { h ->
            drag(h, x, y)
            held = null
            if (h.moved) { settle(); return show() }
            // Only a tap: that's for what's under it.
            editor.press(h.x, h.y)
        }
        val again = tapped
        tapped = null
        waits = false
        when (val wants = editor.lift(x, y)) {
            is PlanEditor.Wants.LabelAt -> ask(PlanAsk("Add a label", "Enter room label:", "Add", "", "Label") { edit { addLabel(it, wants.at) } })
            is PlanEditor.Wants.TappedRoom -> if (again?.key == wants.room.key) { tapped = wants.room; nameRoom() } else open(wants.room)
            null -> Unit
        }
        settle()
        changed()
        editor.toSay()?.let(::say)
    }

    /** A second finger came down, or the touch was taken away. */
    fun takeBack() { if (camera != null) { if (person != null) lookedFrom?.let { p -> went(person!!.copy(turn = p.turn, tilt = p.tilt)) } else began3d?.let { look(it.first) }; began3d = null; return }; waits = false; held?.let { left = editor.plan.shown to it.from; held = null } ?: editor.takeBack(); settle(); show() }
    fun pinch(by: Double, x: Double, y: Double, dx: Double, dy: Double) { if (person != null) { lookedFrom = person; tap = false; lookAround(dx, dy); return step(ln(by) * 6, glides = false) }; camera?.let { return look(it.pan(dx, dy).zoom(by)) }; editor.pan(dx, dy); editor.zoom(by, x, y); show() }
    fun zoomIn() { if (person != null) return step(STEP); camera?.let { return look(it.zoom(1.25)) }; editor.zoom(1.25); show() }
    fun zoomOut() { if (person != null) return step(-STEP); camera?.let { return look(it.zoom(0.8)) }; editor.zoom(0.8); show() }
    fun fit() { if (person != null) return walkTo(_state.value.walkRoom); if (camera != null) { turned = false; scene?.let { camera = it.fit(view.first, view.second) }; show(); return }; editor.fit(); show() }

    // ── In 3D ───────────────────────────────────────────────────────────────

    private var scene: FloorScene? = null
    /** Null: the plan is on screen, not its floor in 3D. */
    private var camera: Camera? = null
    /** What it's a scene of: the edit it was built after, and which floor. */
    private var built: Pair<Any, String>? = null
    /** Someone has turned or moved it, so it stays as they left it. */
    private var turned = false
    /** With several floors, all of them are shown until one is picked. */
    private var stacks = true
    private var began3d: Triple<Camera, Double, Double>? = null

    /** The floor on screen, from above. */
    fun open3d() {
        if (camera != null) return
        finishTyping()
        editor.stopDrawing()
        editor.letGo()
        tapped = null
        built = null
        turned = false
        camera = Camera()
        show()
    }

    // At eye level. The rules are Walker's; the web's are in src/room3d/live.js.
    /** Someone's walking through the floor on screen, or about to. */
    private var walking = false
    private var person: Person? = null
    private var walker: Walker? = null
    /** Where they came in, to say how to get about until they have. */
    private var cameIn: Pt? = null
    private var lookedFrom: Person? = null
    /** The stairs they're on, from the floor they're leaving. */
    private var taking: Floor.Piece? = null
    /** The floor they're on. */
    private var walksOn = ""
    /** Where they were when they stopped walking, and on which floor: it's marked on the plan, and walking goes on from there. */
    private var left: Pair<String, Person>? = null
    private var marked: Pair<Any, Pair<Person, String?>?>? = null
    private var stands: Pair<Any, Walker?>? = null
    /** The finger hasn't gone anywhere yet. */
    private var tap = false
    private var glide: Job? = null
    /** Things that move are unwelcome: go there at once. */
    private var still = false

    /** On from where they were, or else into the biggest room of the floor on screen. @param still the phone is set to show less motion */
    fun walk(still: Boolean) {
        val straight = camera == null
        if (straight) open3d()
        if (!_state.value.canWalk) return
        fromPlan = straight
        this.still = still
        walking = true
        built = null
        person = null
        show()
    }

    /** Stand in a room, by its key, or else in the biggest one. */
    fun walkTo(key: String?) {
        val w = walker ?: return
        glide?.cancel()
        val to = w.wayIn(w.room(key) ?: w.biggest ?: return)
        cameIn = to.at
        went(to)
    }

    /** What someone walking sees, as a view to render, and the key of the room it's of. */
    internal fun ownView(): Pair<String, RoomView>? {
        val p = person ?: return null
        val w = walker ?: return null
        glide?.cancel()
        fun ahead(feet: Double) = w.roomAt(w.walk(p.at, cos(p.turn) * feet, sin(p.turn) * feet))
        // In a doorway it's the room ahead that's seen.
        val room = ahead(1.5) ?: w.roomAt(p.at) ?: ahead(-1.5) ?: cameIn?.let(w::roomAt) ?: w.biggest ?: return null
        // The picture has its own shape: all that's on screen is in it, and more to the sides or above and below.
        val shape = max(max(1.0, view.first) / max(1.0, view.second), RoomGuide.WIDTH.toDouble() / RoomGuide.HEIGHT)
        return room.key to RoomView.of(p, scene!!.eyeLevel, camera!!.lensTan * shape)
    }

    /** They went in from the plan, not from above. */
    private var fromPlan = false

    /** Back to where they went in from. */
    fun backOut() = if (fromPlan) close3d() else leaveWalk()

    /** Back to seeing it from above. */
    fun leaveWalk() { endWalk(); show() }
    private fun endWalk() { glide?.cancel(); person?.let { left = walksOn to it; tells = true }; walking = false; person = null; walker = null; scene = null; built = null; turned = false }

    /** Where someone who was walking on this floor is, as the plan is now, and the room's name, or null if that's no longer a place to stand. */
    private fun standing(): Pair<Person, String?>? {
        val plan = editor.plan
        val (_, p) = left?.takeIf { it.first == plan.shown } ?: return null
        val now = Triple(editor.revision, plan.shown, p)
        marked?.let { if (it.first == now) return it.second }
        val w = standsOn()
        val at = w?.stand(p.at)?.takeIf { distance(it, p.at) <= 2 }
        return at?.let { p.copy(at = it) to w.roomAt(it)?.let { r -> w.rooms.find { (key, _) -> key == r.key }?.second } }.also { marked = now to it }
    }
    private fun unmark() { left = null; marked = null; stands = null; held = null; tells = false }

    /** Where there's room to stand on the floor on screen, or null without a room. */
    private fun standsOn(): Walker? {
        val now = editor.revision to editor.plan.shown
        stands?.let { if (it.first == now) return it.second }
        return Floor.of(editor.plan, editor.usualWall).let { if (it.rooms.isEmpty()) null else Walker(it) }.also { stands = now to it }
    }

    /** In the room last tapped, where walking into it starts. */
    fun standHere() {
        val w = standsOn()
        val p = w?.room(tapped?.key)?.let(w::wayIn) ?: return
        val was = left
        left = editor.plan.shown to p
        val at = standing()?.first?.let { onView(it.at) }
        if (at == null) { left = was; return say("There's no space to stand in that room.") }
        tells = true
        // Its doorway may be off the screen, or under the buttons at the bottom.
        fun into(v: Double, size: Double, end: Double) = if (size < EDGE + end) 0.0 else v.coerceIn(EDGE, size - end) - v
        editor.pan(into(at.x, view.first, EDGE), into(at.y, view.second, BUTTONS))
        show()
    }

    // On the plan, a finger on the dot moves it, and one on the cone turns it.
    /** @param turns the cone, not the dot */
    private class Held(val from: Person, val x: Double, val y: Double, val turns: Boolean, var moved: Boolean = false)
    private var held: Held? = null
    /** They've just come back to the plan, and may not know. */
    private var tells = false
    /** What's picked is what a finger is for. */
    private val movable get() = editor.tool == PlanTool.SELECT && editor.picked.isEmpty()

    private fun onView(p: Pt) = Pt(p.x * SCALE * editor.zoom + editor.panX, p.y * SCALE * editor.zoom + editor.panY)

    private fun hold(x: Double, y: Double): Boolean {
        tells = false
        val p = (if (movable) standing()?.first else null) ?: return false
        val at = onView(p.at)
        val far = distance(x, y, at.x, at.y)
        val knob = distance(x, y, at.x + PlanDrawer.LOOK * cos(p.turn), at.y + PlanDrawer.LOOK * sin(p.turn))
        if (min(far, knob) > FINGER) return false
        held = Held(p, x, y, turns = knob < far)
        show()
        return true
    }

    private fun drag(h: Held, x: Double, y: Double) {
        if (!h.moved && distance(x, y, h.x, h.y) < 6) return
        h.moved = true
        val at = onView(h.from.at)
        val to = if (h.turns) {
            fun way(x: Double, y: Double) = atan2(y - at.y, x - at.x)
            // Right on the dot there's no way to look.
            if (distance(x, y, at.x, at.y) < 6) return
            h.from.copy(turn = (h.from.turn + way(x, y) - way(h.x, h.y)) % (2 * PI))
        } else {
            val by = SCALE * editor.zoom
            val wants = Pt(h.from.at.x + (x - h.x) / by, h.from.at.y + (y - h.y) / by)
            // Beside what's in the way. Off the plan it waits where it last could be.
            h.from.copy(at = standsOn()?.stand(wants)?.takeIf { distance(it, wants) <= 2 } ?: return)
        }
        left = editor.plan.shown to to
        show()
    }

    /** They've moved or turned. */
    private fun went(to: Person) {
        person = to
        val c = scene?.from(to, view.first, view.second) ?: return
        camera = c
        _state.update { it.copy(scene = scene?.seen(c)).walked() }
    }
    private fun PlanState.walked(): PlanState {
        val at = person?.at ?: return copy(walking = false, walkRooms = emptyList(), walkRoom = null)
        val new = copy(walking = true, walkRooms = walker!!.rooms.map { (key, name) -> WalkRoom(key, name) }, walkRoom = walker!!.roomAt(at)?.key, hint = if (at != cameIn) "" else if (walker!!.hasStairs) "Drag to look around · tap the floor or the stairs to go there" else "Drag to look around · tap the floor to walk there")
        return new.copy(described = "Walking through ${if (severalFloors) floorLabel else "the floor plan"}" + if (new.walkRoom != null) ": ${new.walkLabel}" else "")
    }

    private fun lookAround(dx: Double, dy: Double) {
        val from = lookedFrom ?: return
        if (tap && dx * dx + dy * dy < 36) return
        tap = false
        // As far as the finger goes across the picture.
        val each = 2 * atan(camera!!.lensTan) / max(1.0, view.second)
        went(person!!.copy(turn = (from.turn - dx * each) % (2 * PI), tilt = (from.tilt + dy * each).coerceIn(-1.2, 1.2)))
    }

    /** Ahead, or back, as far as there's room to. */
    private fun step(feet: Double, glides: Boolean = true) {
        val p = person ?: return
        val to = walker!!.walk(p.at, cos(p.turn) * feet, sin(p.turn) * feet)
        if (glides) glideTo(to, 0.3) else { glide?.cancel(); went(p.copy(at = to)) }
    }

    /** To the floor at this point of the picture, if that's what is there. */
    private fun goTo(x: Double, y: Double) {
        val hit = scene?.hit(camera!!, x, y) ?: return
        walker!!.flightAt(hit)?.let { return take(it) }
        if (hit.z >= 0.15) return
        val to = walker!!.stand(Pt(hit.x, hit.y)) ?: return
        if (distance(to, Pt(hit.x, hit.y)) <= 2) glideTo(to)
    }

    /** To the foot of the stairs, and off them on the next floor. */
    private fun take(flight: Floor.Piece) {
        val plan = editor.plan
        val next = plan.levels.indexOfFirst { it.id == plan.shown } + if (flight.down) -1 else 1
        val level = plan.levels.getOrNull(next) ?: return say("There's no floor ${if (flight.down) "below" else "above"} these stairs yet.")
        if (Floor.of(editor.allFloors()[next], editor.usualWall).rooms.isEmpty()) return say("${level.name} has no rooms to walk through yet.")
        val go = { taking = flight; showFloor(level.id); taking = null }
        walker!!.foot(flight)?.let { glideTo(it, then = go) } ?: go()
    }

    private fun glideTo(to: Pt, seconds: Double = min(1.6, 0.35 + distance(to, person!!.at) / 12), then: () -> Unit = {}) {
        glide?.cancel()
        val from = person!!.at
        if (still) { went(person!!.copy(at = to)); return then() }
        glide = scope.launch {
            val frames = max(1, (seconds * 1000 / FRAME).roundToInt())
            for (i in 1..frames) {
                delay(FRAME)
                val t = (i.toDouble() / frames).let { it * it * (3 - 2 * it) }
                went((person ?: return@launch).copy(at = if (i == frames) to else Pt(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)))
            }
            then()
        }
    }

    /** The floor someone's walking on, as the plan is now. False: there's no room left to stand in. */
    private fun buildInside(): Boolean {
        val plan = editor.plan
        val now = editor.revision to "in ${plan.shown}"
        if (now == built) return true
        val floor = Floor.of(plan, editor.usualWall)
        if (floor.rooms.isEmpty()) return false
        val same = now.second == built?.second
        built = now
        glide?.cancel()
        val w = Walker(floor)
        walker = w
        // How far off the ground it is: up from the main floor, or down.
        val all = plan.levels.map { it.id }
        val here = all.indexOf(plan.shown)
        val main = all.indexOf(plan.main)
        val up = if (here == main) 0.0 else editor.allFloors().subList(min(here, main), max(here, main)).sumOf { it.ceiling + FloorScene.BETWEEN }
        val made = FloorScene(floor, inside = if (here < main) -up else up, depth = toFloorBelow())
        scene = made
        val stays = person?.takeIf { same }?.let { p -> w.stand(p.at)?.let { p.copy(at = it) } }
        val to = stays ?: taking?.let(w::off) ?: standing()?.first ?: w.wayIn(w.biggest!!)
        walksOn = plan.shown
        unmark()
        if (stays == null) cameIn = to.at
        person = to
        camera = made.from(to, view.first, view.second)
        return true
    }

    /** How far down the stairs on this floor go. */
    private fun toFloorBelow() = editor.plan.levels.indexOfFirst { it.id == editor.plan.shown }.let { i -> if (i > 0) editor.allFloors()[i - 1].ceiling + FloorScene.BETWEEN else FloorScene.usualDepth }

    /** The whole house, in 3D. */
    fun showAllFloors() { stacks = true; show() }

    /** Back to the plan. */
    fun close3d() { leave3d(); show() }
    private fun leave3d() { endWalk(); camera = null; scene = null; built = null; began3d = null }

    private fun look(from: Camera) { if (from != camera) { camera = from; turned = true; _state.update { it.copy(scene = scene?.seen(from)) } } }

    /** As the plan is now. */
    private fun build() {
        if (camera == null) return
        // What's picked is worked on in the plan.
        if (editor.picked.isNotEmpty() || editor.drawing) return leave3d()
        if (walking) { if (buildInside()) return; endWalk() }
        val all = stacks && editor.plan.several
        val now = editor.revision to if (all) "" else editor.plan.shown
        val was = built?.second
        if (now == built) return
        val same = now.second == was
        // One floor and a stack are looked at from different heights.
        if (was != null && was.isEmpty() != all) turned = false
        built = now
        val made = FloorScene((if (all) editor.allFloors() else listOf(editor.plan)).map { Floor.of(it, editor.usualWall) }, scene?.origin?.takeIf { same }, depth = if (all) FloorScene.usualDepth else toFloorBelow())
        scene = made
        if (!same || !turned) camera = made.fit(view.first, view.second, camera?.takeIf { scene != null && (same || turned) }).also { turned = false }
    }

    // ── Tools ───────────────────────────────────────────────────────────────

    fun use(tool: PlanTool) {
        finishTyping()
        if (_state.value.locked(tool)) return locked("${tool.label} is part of full access.")
        tapped = null
        editor.use(tool)
        show()
    }

    fun stopDrawing() { finishTyping(); editor.stopDrawing(); changed() }
    fun undo() { finishTyping(); editor.undo(); changed() }
    fun redo() { finishTyping(); editor.redo(); changed() }
    fun showGrid(on: Boolean) { _state.update { it.copy(grid = on) }; show() }
    fun showDimensions(on: Boolean) { _state.update { it.copy(dimensions = on) }; show() }
    fun snap(on: Boolean) { editor.snap.on = on; show() }
    fun snapReach(points: Int) { editor.snap.threshold = points.coerceIn(PlanState.SNAP_REACH).toDouble(); show() }
    fun wallThickness(halfInches: Int) = edit { thicken(halfInches.coerceIn(PlanState.WALLS) * SCALE / 24) }
    fun measure(unit: PlanUnit) = edit { measure(unit) }

    fun clearAll() = ask(PlanAsk("Clear floor plan", if (editor.plan.several) "Clear ${editor.plan.level.name}? The other floors stay as they are. You can undo this." else "Clear the entire floor plan? You can undo this.", "Clear", destructive = true) {
        _state.update { it.copy(feng = null) }
        edit { replace(); use(PlanTool.WALL) }
    })

    // ── Floors ──────────────────────────────────────────────────────────────

    fun showFloor(id: String) = turnTo { if (camera != null) stacks = false; editor.showFloor(id) }
    fun addFloor(above: Boolean) = turnTo { editor.addFloor(above, _state.value.copiesOutside) }
    fun copyOutside(on: Boolean) = _state.update { it.copy(copiesOutside = on) }
    fun showUnder(on: Boolean) { editor.showsUnder = on; show() }

    /** The one on screen. */
    fun renameFloor() = ask(PlanAsk("Rename floor", null, "Save", editor.plan.level.name, "Floor name", 40) { edit { nameFloor(it) } })

    fun deleteFloor() {
        val name = editor.plan.level.name
        ask(PlanAsk("Delete floor", "Delete $name and everything on it? You can undo this.", "Delete", destructive = true) { turnTo { editor.deleteFloor() }; say("$name deleted.") })
    }

    private fun turnTo(how: () -> Unit) {
        finishTyping()
        tapped = null
        _state.update { it.copy(feng = null) }
        how()
        changed()
    }

    // ── What's picked ───────────────────────────────────────────────────────

    fun selectAll() { finishTyping(); editor.selectAll(); show() }
    fun letGo() { finishTyping(); tapped = null; editor.letGo(); show() }
    fun deletePicked() = edit { delete() }
    fun copy() { finishTyping(); editor.copy(); show() }
    fun paste() = edit { paste() }
    fun duplicate() = edit { duplicate() }
    fun mirror() = edit { mirror() }
    fun detach() = edit { detach() }
    fun turn(degrees: Double) = edit { turnBy(degrees) }
    fun reverseDoor() = edit { reverseDoor() }
    fun invertDoor() = edit { invertDoor() }
    fun flipStairs() = edit { flipStairs() }

    /** Sizes being typed, for the part with that id. */
    private class Typing(val id: String?, val width: String?, val depth: String?, val rotation: String?, val tall: String?, val sill: String?)
    private var typing: Typing? = null
    private var ceilingTyped: String? = null

    /** The same, for this floor's ceiling. */
    fun typingCeiling(text: String) { ceilingTyped = text }

    /** Keeps what's in the boxes as it's typed, until [finishTyping]. */
    fun typing(id: String?, width: String?, depth: String?, rotation: String?, tall: String?, sill: String?) { typing = Typing(id, width, depth, rotation, tall, sill) }

    /** Uses what was typed, on what it was typed for. It's called before anything else is done, so a tap elsewhere doesn't lose it or give it to the next part. Returns what's picked, to show how it came out. */
    fun finishTyping(): PickedPart? {
        ceilingTyped?.let { text ->
            ceilingTyped = null
            edit { raiseCeiling(text) }
            editor.toSay()?.let(::say)
        }
        val t = typing ?: return _state.value.picked
        typing = null
        val now = _state.value.picked
        if (now != null && now.id == t.id) {
            if (listOf(t.width to now.width, t.depth to now.depth, t.rotation to now.rotation).any { (typed, was) -> typed != null && typed.trim() != was }) resize(t.width, t.depth, t.rotation)
            raise(t.tall, t.sill)
        }
        return _state.value.picked
    }

    /** As typed; what isn't a number stays as it was. */
    fun resize(width: String?, depth: String?, rotation: String?) {
        val now = _state.value.picked ?: return
        fun new(typed: String?, was: String?) = typed?.takeIf { it.trim() != was }?.trim()?.replace(',', '.')?.toDoubleOrNull()
        val unit = _state.value.unit
        val w = new(width, now.width)?.takeIf { it > 0 }?.let { Measure.toFeet(it, unit) }
        val d = new(depth, now.depth)?.takeIf { it > 0 }?.let { Measure.toFeet(it, unit) }
        val r = new(rotation, now.rotation)
        if (w != null || d != null || r != null) edit { resize(w, d, r) } else show()
        val opening = (editor.only as? Pick.OfOpening)?.opening
        if (w != null && opening != null && opening.width < w * SCALE - 1) say("That’s as wide as fits here.")
    }

    /** What the Door tool places from now on. */
    fun placeDoors(kind: DoorKind) { finishTyping(); editor.doorToPlace = kind; show() }

    fun turnInto(kind: DoorKind) = edit { turnInto(kind) }

    /** As typed; nothing is the usual, and what isn't a height stays as it was. */
    fun raise(tall: String?, sill: String?) {
        for ((typed, isSill) in listOf(tall to false, sill to true)) {
            val now = _state.value.picked ?: return
            val was = (if (isSill) now.sill else now.tall) ?: continue
            if (typed == null || typed.trim() == was) continue
            val feet = if (typed.isBlank()) null else Measure.typedHeight(typed, _state.value.unit, max(12.0, editor.plan.ceiling))
            if (typed.isNotBlank() && (feet == null || feet == 0.0 && !isSill)) { say(if (_state.value.unit == PlanUnit.METRES) "Type a height like 2.1 or 210 cm." else "Type a height like 6' 8\" or 80\"."); continue }
            if (feet == null && (if (isSill) "sill" else "height") !in editor.hole?.rest.orEmpty()) continue
            edit { raise(feet, isSill) }
            editor.toSay()?.let(::say)
        }
    }

    fun renameLabel() {
        val label = (editor.only as? Pick.OfLabel)?.label ?: return
        ask(PlanAsk("Edit label", null, "Save", label.text, "Label") { edit { rename(it) } })
    }

    /** The room last tapped. */
    fun nameRoom() {
        val room = tapped ?: return
        ask(PlanAsk("Name this room", null, "Save", editor.plan.roomNames[room.key].orEmpty(), "Room name") { edit { nameRoom(room, it) } })
    }

    /** For the room last tapped: one of PlanCatalog.floors, or null for none. */
    fun pickFloor(id: String?) { val room = tapped ?: return; if (id == null || PlanCatalog.floors.any { it.id == id }) edit { finishRoom(room, "floor", id) } }

    /** One of PlanCatalog.paints, or any color as "#a3b18f", or null for none. */
    fun pickWalls(id: String?) {
        val room = tapped ?: return
        val to = if (id?.startsWith("#") == true) id.lowercase() else id
        if (to == null || Finish.of(JsonObject(mapOf("wall" to JsonPrimitive(to)))).wall != null) edit { finishRoom(room, "wall", to) }
    }

    fun finishEveryRoom() {
        val room = tapped ?: return
        if (_state.value.finish?.any != true) return
        edit { finishLike(room) }
        say(if (editor.plan.several) "Every room on this floor now has this floor and wall color." else "Every room now has this floor and wall color.")
    }

    private fun drawFloors() {
        if (floors?.isActive == true || _state.value.floorPictures.isNotEmpty()) return
        floors = scope.launch {
            val made = withContext(worker) { PlanCatalog.floors.mapNotNull { f -> images.jpeg(f.swatch(), 90)?.let { keep("floor-${f.id}.jpg", it) }?.let { f.id to it } }.toMap() }
            _state.update { it.copy(floorPictures = made) }
        }
    }

    fun add(piece: PlanFurniture) {
        if (!unlocked("Furniture")) return
        edit { addFurniture(piece.id, piece.name, piece.width, piece.height, mapOf("color" to JsonPrimitive(piece.color))) }
    }

    // ── A picture to trace ──────────────────────────────────────────────────

    fun addPicture(bytes: ByteArray) {
        if (!unlocked("Tracing a picture")) return
        work("Opening the picture…", {
            val (jpeg, size) = withContext(worker) { images.toRoomPhoto(bytes, TRACED)?.let { it to images.size(it) } ?: (null to null) }
            if (jpeg == null || size == null) return@work say("That picture didn’t open. Try another one.")
            val url = withContext(worker) { "data:image/jpeg;base64," + Base64.encode(jpeg) }
            edit { addPicture(url, size.width, size.height, mapOf("originalWidth" to JsonPrimitive(size.width), "originalHeight" to JsonPrimitive(size.height))) }
        })
    }
    fun pictureFailed() = say("That picture didn’t open. Try another one.")

    fun fade(opacity: Double) { editor.fade(opacity); show() }
    fun centerPicture() = edit { centerPicture() }

    /** Finds the lines on the picture, or turns them on and off. */
    fun snapToPicture() {
        val picture = (editor.only as? Pick.OfPicture)?.picture ?: return
        picture.snaps?.let { snaps -> return edit { snapTo(picture.id, snaps.turned(!snaps.on)) } }
        work("Detecting lines…", {
            val snaps = withContext(worker) {
                val bytes = fromDataUrl(picture.dataUrl)
                val size = bytes?.let(images::size)
                if (bytes == null || size == null) null else images.pixels(bytes, Snaps.widthFor(size.width, size.height))?.let { Snaps.find(it, size.width, size.height) }
            }
            if (snaps == null || snaps.across.isEmpty() && snaps.down.isEmpty()) say("Could not analyze this image for snap points.") else edit { snapTo(picture.id, snaps) }
        })
    }

    // ── Files ───────────────────────────────────────────────────────────────

    fun withDimensions(on: Boolean) = _state.update { it.copy(withDimensions = on) }

    /** With several floors, a picture is of one, so it says which. */
    private fun pictureName(ending: String): String {
        val floor = if (editor.plan.several) editor.plan.level.name.lowercase().map { if (it.isLetterOrDigit()) it else '-' }.joinToString("").split('-').filter { it.isNotEmpty() }.joinToString("") { "-$it" } else ""
        return "floor-plan$floor.$ending"
    }

    fun exportPng() = export(pictureName("png")) { state ->
        picture(state, _state.value.withDimensions, null, null)
    }

    fun exportSvg() = export(pictureName("svg")) { state ->
        val dimensions = _state.value.withDimensions
        val unit = _state.value.unit
        val wall = editor.usualWall
        withContext(worker) { copy(state).let { plan -> finished(plan, wall, unit, dimensions).svg(plan.pictures.associate { it.id to it.dataUrl }).encodeToByteArray() } }
    }

    fun exportFile() = export("decorait-layout-${words.fullDay().second}.decorait-layout.json", "Layout saved as file.", whole = true) { state ->
        withContext(worker) { pretty.encodeToString(JsonObject.serializer(), buildJsonObject { put("format", FORMAT); put("version", 1); put("state", state) }).encodeToByteArray() }
    }

    private fun export(name: String, done: String? = null, whole: Boolean = false, make: suspend (JsonObject) -> ByteArray?) {
        finishTyping()
        if (!unlocked("Exporting")) return
        if (if (whole) editor.plan.blank else editor.plan.empty) return say("There’s nothing to export yet. Draw something first.")
        work("Preparing the file…", {
            val path = make(if (whole) editor.plan.save() else editor.plan.saveShown())?.let { withContext(worker) { keep(name, it) } }
            _state.update { if (path == null) it.copy(said = "The file couldn’t be made. This phone may be out of space.") else it.copy(file = path, said = done) }
        })
    }

    /** The app has shown the file. */
    fun shared() = _state.update { it.copy(file = null) }

    /** A layout file, or a DXF or PDF drawing. @param name with its ending */
    fun openFile(name: String, bytes: ByteArray) {
        val start = bytes.copyOf(min(bytes.size, 1024)).decodeToString()
        val ending = name.substringAfterLast('.', "").lowercase()
        when {
            ending == "dwg" || start.startsWith("AC10") -> failed("DWG files can’t be read directly yet. In your CAD app, use “Save As” → DXF and import that file.")
            ending == "pdf" || "%PDF-" in start -> bringIn(name) { Pdf.read(bytes) }
            ending == "dxf" -> bringIn(name) { Dxf.read(bytes.decodeToString()) }
            else -> openLayout(bytes)
        }
    }

    private fun failed(why: String) = ask(PlanAsk("Import failed", why, "OK", tells = true) {})

    private var replaces = false

    /** Reads the drawing, for [importer] to go through with them. */
    private fun bringIn(file: String, read: () -> Drawing) {
        replaces = _state.value.editing
        fun go() = work("Reading the drawing…", {
            val found = withContext(worker) { try { Result.success(Reading.of(file, read())) } catch (e: UnreadablePlan) { Result.failure(e) } catch (e: RuntimeException) { Result.failure(e) } }
            found.fold({ importer.begin(it) }, { failed((it as? UnreadablePlan)?.message ?: "Could not read this file.") })
        })
        if (!replaces) leaving(::go)
        else if (editor.plan.empty) go()
        else ask(PlanAsk("Import floor plan", if (editor.plan.several) "Replace ${editor.plan.level.name} with the imported floor plan? The other floors stay as they are. You can undo this." else "Replace the current layout with the imported floor plan? You can undo this.", "Replace") { go() })
    }

    /** One step to undo, when it's in a plan that was open. */
    private fun imported(from: Reading, built: Reading.Built) {
        val l = built.layout
        val plan = Plan().apply {
            corners = l.corners; walls = l.walls; furniture = l.furniture
            unit = editor.plan.unit
            wallThickness = if (replaces) editor.plan.wallThickness else USUAL_WALL
            pictures = listOfNotNull(built.under?.let { u -> RefImage(Plan.newId("ref-image-import"), u.dataUrl, u.x, u.y, u.width, u.height, 1.0, rest = mapOf("originalWidth" to JsonPrimitive(u.width), "originalHeight" to JsonPrimitive(u.height), "name" to JsonPrimitive("Original drawing (${from.file})"))) })
        }
        // A name within a room is that room's.
        val rooms = plan.rooms()
        val names = LinkedHashMap<String, String>()
        plan.labels = l.labels.filter { label -> val key = rooms.find { inside(Pt(label.x, label.y), it.points) }?.key; if (key == null || key in names) true else { names[key] = label.text; false } }
        plan.roomNames = names
        val state = plan.save()
        tapped = null
        if (replaces) { editor.use(PlanTool.SELECT); editor.replace(state) } else { put(state, null, ""); editor.unsaved = true }
        editor.fit()
        changed()
        fun some(n: Int, what: String) = if (n > 0) "$n $what" else null
        val parts = listOfNotNull("${l.walls.size} walls", some(l.report.doors, "doors"), some(l.report.windows, "windows"), some(names.size, "named rooms"), some(l.report.furniture, "furniture"))
        val size = if (l.report.width > 0) " · ${Measure.length(l.report.width, plan.unit)} × ${Measure.length(l.report.height, plan.unit)}" else ""
        _state.update { it.copy(editing = true, said = ("Imported ${parts.joinToString()}$size. The original drawing is kept underneath. " + (from.warnings + l.report.warnings).distinct().joinToString(" ")).trim()) }
    }

    private fun openLayout(bytes: ByteArray): Unit = leaving {
        work("Opening the file…", {
            val state = withContext(worker) {
                val file = try { json.parseToJsonElement(bytes.decodeToString().removePrefix("\uFEFF")) as? JsonObject } catch (_: IllegalArgumentException) { null }
                (file?.get("state") as? JsonObject)?.takeIf { (file["format"] as? JsonPrimitive)?.contentOrNull in FORMATS }
            }
            if (state == null || !put(state, null, "")) return@work say("That isn’t a DecorAIt layout, DXF or PDF file.")
            editor.unsaved = true
            show()
            store()
            _state.update { it.copy(editing = true, said = "Layout loaded from file.") }
        })
    }
    fun fileFailed() = say("Could not read the file.")

    private fun copy(state: JsonObject) = Plan().apply { restore(state) }

    private fun finished(plan: Plan, wall: Double, unit: PlanUnit, dimensions: Boolean): PlanDrawing =
        PlanDrawer(plan, wall, unit).plan(finished = true, dimensions = dimensions).let { shapes -> (shapes.around(20.0) ?: plan.bounds()).let { PlanDrawing(shapes, it.x, it.y, it.width, it.height) } }

    /** @param longest its longer side; null: twice the plan's size, or as much as a phone can hold */
    private suspend fun picture(state: JsonObject, dimensions: Boolean, longest: Int?, quality: Int?): ByteArray? {
        val wall = editor.usualWall
        val unit = _state.value.unit
        return withContext(worker) {
            val plan = copy(state)
            val drawing = finished(plan, wall, unit, dimensions)
            val by = if (longest != null) longest / max(drawing.width, drawing.height) else min(2.0, sqrt(MOST_PIXELS / (drawing.width * drawing.height)))
            images.plan(drawing, max(1, (drawing.width * by).roundToInt()), max(1, (drawing.height * by).roundToInt()), plan.pictures.mapNotNull { p -> fromDataUrl(p.dataUrl)?.let { p.id to it } }.toMap(), quality)
        }
    }

    private fun keep(name: String, bytes: ByteArray): String? = (dir / name).takeIf { writeWhole(fs, it) { bytes } }?.toString()

    // ── Feng shui ───────────────────────────────────────────────────────────

    private var better: List<Placed>? = null

    fun fengShui() {
        if (!unlocked("Feng shui")) return
        val plan = editor.plan
        when {
            drawer.rooms.size > 1 -> return say("Feng shui analysis only supports single-room layouts. Your plan has multiple enclosed rooms.")
            plan.furniture.isEmpty() && plan.walls.isEmpty() -> return say("Draw walls and add furniture in the layout editor before running feng shui analysis.")
            plan.furniture.isEmpty() -> return say("Add furniture to your floor plan first. Feng shui analysis rearranges furniture — it won’t modify walls, doors, or windows.")
        }
        val state = plan.saveShown()
        val wall = editor.usualWall
        val unit = _state.value.unit
        work("Checking the feng shui…", {
            val (found, best) = withContext(worker) {
                val copy = copy(state)
                val rules = PlanFengShui(copy, wall)
                val report = rules.report()
                val best = rules.better()
                fun drawn(items: List<Item>) = copy.bounds().let { PlanDrawing(PlanDrawer(copy, wall, unit).plan(items), it.x, it.y, it.width, it.height) }
                PlanFeng(report.score, report.summary, report.advice.map { it.tip() }, drawn(copy.furniture), best?.let { drawn(PlanFengShui.with(copy.furniture, it.places)) }, best?.score) to best?.places
            }
            better = best
            _state.update { it.copy(feng = found) }
        })
    }

    private fun PlanAdvice.tip() = PlanTip(name.ifEmpty { "Furniture" }, principle, text, priority)

    fun applyBetter() {
        val places = better ?: return
        edit { change { plan -> plan.furniture = PlanFengShui.with(plan.furniture, places) } }
        _state.update { it.copy(feng = null, said = "Layout applied.") }
    }

    fun closeFeng() = _state.update { it.copy(feng = null) }

    // ── For the room renders ────────────────────────────────────────────────

    /** A copy of the plan as it is, with the usual wall's thickness; null, and why is said, when it has no rooms. */
    internal fun forRooms(): Pair<Plan, Double>? {
        if (!unlocked("Rendering a room")) return null
        if (drawer.rooms.isEmpty()) { say("Draw an enclosed room first to render it in 3D."); return null }
        return copy(editor.plan.saveShown()) to editor.usualWall
    }
    internal val onFloor get() = editor.plan.shown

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
    private fun locked(what: String) { if (!offerPlan()) say("$what It comes with a DecorAIt subscription.") }
    private fun unlocked(what: String): Boolean { if (!_state.value.full) locked("$what is part of full access."); return _state.value.full }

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

    private fun edit(how: PlanEditor.() -> Unit) { finishTyping(); editor.how(); changed() }

    private fun changed() { show(); store() }

    private fun show() {
        val s = _state.value
        val e = editor
        val plan = e.plan
        val now = listOf(e.revision, e.picked.map { it.id }, e.showsUnder)
        val base = if (now == drawn) s.base else {
            drawer = PlanDrawer(plan, e.usualWall, plan.unit, plan.pictures.mapNotNull { p -> lines.getOrPut(p.id) { Underlay.read(p.dataUrl) }?.let { p.id to it } }.toMap(), e.under).apply { files = plan.pictures.mapNotNull { p -> file(p.id, p.dataUrl)?.let { p.id to it } }.toMap() }
            drawn = now
            plan.followRooms(drawer.rooms)
            drawer.plan(picked = e.picked.map { it.id }.toSet())
        }
        // Undo or a dragged wall can take the room away.
        tapped = tapped?.let { t -> drawer.rooms.find { it.key == t.key } }
        val shown = tapped.takeIf { !waits }
        val rooms = drawer.rooms.size
        build()
        val seen = camera?.let { c -> scene?.seen(c) }
        val nothing = scene?.empty == true
        val here = if (seen == null) standing() else null
        _state.update {
            it.copy(
                name = e.kept.name, unit = plan.unit,
                working = if (plan.blank && id == null) null else it.copy(name = e.kept.name).title,
                blank = plan.blank, floors = plan.levels.asReversed().map { l -> PlanFloor(l.id, l.name, l.id == plan.shown) }, showsUnder = e.showsUnder, underLabel = if (plan.below != null) "Show the floor below faintly" else "Show the floor above faintly",
                empty = plan.empty, unsaved = e.unsaved, tool = e.tool, hint = if (seen == null) (if (tells && here != null && movable) "Drag the dot to move where you stand · drag the cone to look another way" else e.hint) else if (nothing) "Draw a room and it appears here." else "Drag to turn it · use two fingers to move and zoom", scene = seen, allFloors = seen != null && stacks && plan.several && !walking, canWalk = rooms > 0, marked = here != null, doorToPlace = e.doorToPlace.takeIf { _ -> e.tool == PlanTool.DOOR }, canUndo = e.canUndo, canRedo = e.canRedo, canPaste = e.canPaste, drawing = e.drawing,
                picked = picked(), room = shown?.let { r -> plan.roomNames[r.key] ?: "Unnamed room" }, canStand = shown != null && standsOn()?.let { w -> w.room(shown.key) != null && here?.let { p -> w.roomAt(p.first.at)?.key } != shown.key } == true, finish = shown?.let { r -> Finish.of(plan.roomFinishes[r.key]).let { RoomFinish(it.floor, it.wall) } },
                snaps = e.snap.on, snapReach = e.snap.threshold.roundToInt(), wall = (e.usualWall * 24 / SCALE).roundToInt(), wallLabel = wallLabel(e.usualWall / SCALE, plan.unit),
                ceiling = if (plan.hasCeiling) Measure.length(plan.ceiling, plan.unit) else "", usualCeiling = Measure.length(USUAL_CEILING, plan.unit),
                back = if (it.grid) PlanDrawer.grid(e) else emptyList(), base = base, over = drawer.over(e, it.dimensions, tapped, here?.first, movable), zoom = e.zoom, panX = e.panX, panY = e.panY,
                described = if (seen != null && stacks && plan.several) "3D view of all ${plan.levels.size} floors" else (if (seen != null) "3D view. " else "") + (if (plan.several) "${plan.level.name}: floor plan with" else "Floor plan with") + " ${count(plan.walls.size, "wall")}, ${count(rooms, "room")} and ${count(plan.furniture.size, "piece")} of furniture" + if (here == null) "" else ". Where you were walking is marked" + (here.second?.let { name -> ": $name" } ?: ""),
            ).walked()
        }
    }

    private fun count(n: Int, what: String) = "$n $what${if (n == 1) "" else "s"}"

    private fun picked(): PickedPart? {
        val e = editor
        fun size(units: Double) = Measure.size(units, e.plan.unit)
        if (e.picked.isEmpty()) return null
        val copies = e.canCopy
        val part = when (val p = e.only) {
            null -> PickedPart("${e.picked.size} selected", turns = true, copies = copies, detaches = e.canDetach)
            is Pick.OfWall -> PickedPart("Wall · ${Measure.length(distance(p.wall.start, p.wall.end) / SCALE, _state.value.unit)}", turns = true, detaches = e.canDetach)
            is Pick.OfItem -> PickedPart(p.item.name.ifEmpty { "Furniture" }, size(p.item.width), size(p.item.height), Measure.fixed(p.item.rotation, 0), turns = true, stairsDown = if (p.item.typeId == Plan.STAIRS) p.item.direction == "down" else null, copies = copies)
            is Pick.OfLabel -> PickedPart("Label · ${p.label.text}", isLabel = true, copies = copies)
            is Pick.OfOpening -> p.opening.run { opening(type, kind, width, swingRight, rest) }
            is Pick.OfFree -> p.opening.run { opening(type, kind, distance(start, end), swingRight, rest) }
            is Pick.OfPicture -> PickedPart(
                if (lines[p.picture.id] != null) "Original drawing" else "Reference image", opacity = p.picture.opacity, unseen = traced[p.picture.id].isNullOrEmpty() && lines[p.picture.id] == null,
                snapLabel = if (lines[p.picture.id] != null) null else p.picture.snaps?.let { if (it.on) "Snap: on · ${it.corners.size} pts" else "Snap: off" } ?: "Snap to image",
            )
        }
        return part.copy(id = e.only?.id)
    }

    /** 4.5″, or 11 cm. */
    private fun wallLabel(feet: Double, unit: PlanUnit) = Measure.fixed(feet * 12, 1).toDouble().let { if (unit == PlanUnit.METRES) "${(it * 2.54).roundToInt()} cm" else "${Measure.fixed(it, 1).removeSuffix(".0")}″" }

    private fun opening(type: String, kind: DoorKind, width: Double, right: Boolean, saved: Map<String, JsonElement>): PickedPart {
        val plan = editor.plan
        val shape = if (type == "door") doorShape(kind, right, width, editor.usualWall) else null
        val at = heights(type, saved, plan.ceiling)
        fun long(feet: Double) = Measure.length(feet, plan.unit)
        return PickedPart(
            when (type) { "door" -> kind.label; "garage" -> "Garage door"; else -> "Window" }, Measure.size(width, plan.unit),
            reverse = if (shape?.sides != true) null else if (kind == DoorKind.POCKET) "Slide the other way" else "Reverse swing", inverts = (shape?.out ?: 0.0) > 0,
            door = kind.takeIf { type == "door" }, tall = long(at.tall), sill = if (type == "window") long(at.sill) else null,
        )
    }

    /** Written once, for the app to draw. */
    private fun file(picture: String, dataUrl: String): String? = traced.getOrPut(picture) {
        val bytes = if (dataUrl.startsWith("data:image/svg")) null else fromDataUrl(dataUrl)
        if (bytes == null || images.size(bytes) == null) "" else keep("traced-${dataUrl.encodeUtf8().sha256().hex().take(24)}.img", bytes).orEmpty()
    }.ifEmpty { null }

    private fun clear() {
        listing?.cancel()
        working?.cancel()
        keeping?.cancel()
        floors?.cancel()
        opening?.cancel()
        waits = false
        leave3d()
        unmark()
        stacks = true
        editor.open(null)
        editor.plan.unit = PlanUnit.FEET
        editor.use(PlanTool.WALL)
        editor.doorToPlace = DoorKind.SWING
        tapped = null
        better = null
        traced.clear()
        lines.clear()
        importer.clear()
        _state.update { PlanState(signedIn = it.signedIn, full = it.full) }
        show()
    }

    /** Signing out: no plan of theirs stays on the phone. */
    internal suspend fun forget() {
        listOf(listing, working, keeping, floors).forEach { it?.cancelAndJoin() }
        clear()
        withContext(worker) { draft.delete(); try { fs.deleteRecursively(dir) } catch (_: IOException) { } }
    }

    /** What can be put on a plan, by kind of room. */
    fun furniture(category: String): List<PlanFurniture> = PlanCatalog.furniture.filter { it.category == category }

    /** How a piece looks from above. */
    fun drawing(piece: PlanFurniture): PlanDrawing {
        val item = Item("", piece.id, piece.name, 0.0, 0.0, piece.width * SCALE, piece.height * SCALE)
        val side = max(item.width, item.height) * 1.08
        return PlanDrawing(PlanDrawer(Plan(), 8.0, PlanUnit.FEET).plan(listOf(item)), item.width / 2 - side / 2, item.height / 2 - side / 2, side, side)
    }

    /** "living" → "Living" */
    fun categoryName(category: String) = category.replaceFirstChar(Char::uppercase)

    private companion object {
        const val UNTITLED = "Untitled layout"
        const val FORMAT = "decorait-layout"
        val FORMATS = setOf(FORMAT, "decorai-layout")
        const val PREVIEW = 120
        const val TRACED = 2000
        /** How long a second tap can take. */
        private const val SECOND_TAP = 350L
        /** Feet at a time while walking, and how often it's drawn on the way there, in ms. */
        private const val STEP = 2.0
        private const val FRAME = 16L
        /** How near a finger has to be to where someone stands, in the view's points. */
        private const val FINGER = 22.0
        /** How far inside the view where someone stands is brought. */
        private const val EDGE = 56.0
        /** As high as they reach, and a finger more. */
        private const val BUTTONS = 144.0
        const val SETTLE = 600L
        /** 4000 × 4000, about 64 MB while it's drawn. */
        const val MOST_PIXELS = 16_000_000.0
        val pretty = Json { prettyPrint = true; prettyPrintIndent = "  " }
    }
}
