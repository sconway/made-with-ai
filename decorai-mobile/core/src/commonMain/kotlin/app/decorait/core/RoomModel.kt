package app.decorait.core

import app.decorait.core.image.ImageTools
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.JobRequest
import app.decorait.core.plan.Box
import app.decorait.core.plan.Floor
import app.decorait.core.plan.Measure
import app.decorait.core.plan.Plan
import app.decorait.core.plan.PlanCatalog
import app.decorait.core.plan.PlanDrawing
import app.decorait.core.plan.PlanUnit
import app.decorait.core.plan.Pt
import app.decorait.core.plan.RoomGuide
import app.decorait.core.plan.RoomView
import app.decorait.core.plan.RoomViews
import app.decorait.core.plan.Sketch
import app.decorait.core.plan.distance
import app.decorait.core.plan.inside
import app.decorait.core.plan.jsRound
import app.decorait.core.store.writeWhole
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okio.FileSystem
import okio.IOException
import okio.Path
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.max
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

data class RoomChoice(val id: String, val name: String)

/** @param picture a file */
data class RoomRender(val id: String, val picture: String, val caption: String)

data class RoomState(
    val open: Boolean = false,
    val rooms: List<RoomChoice> = emptyList(),
    val roomId: String = "",
    /** "12 × 10 ft, 120 sq ft, 1 window" */
    val facts: String = "",
    /** The plan, with the room and the camera marked. */
    val map: PlanDrawing? = null,
    /** Where the camera can stand; none if the room is too small. */
    val views: List<RoomChoice> = emptyList(),
    val viewId: String? = null,
    val styleId: String = PlanCatalog.roomStyles.first().id,
    /** The 3D guide, as a file. */
    val guide: String? = null,
    val guideCaption: String = "",
    /** Of this room, oldest first. */
    val renders: List<RoomRender> = emptyList(),
    /** The render on show; null: the guide. */
    val shown: RoomRender? = null,
    val rendering: Boolean = false,
    val error: String? = null,
) {
    val roomName get() = rooms.find { it.id == roomId }?.name.orEmpty()
    val button get() = if (rendering) "Rendering…" else if (renders.isEmpty()) "Render room" else "Render again"
    val canRender get() = guide != null && !rendering
    val picture get() = shown?.picture ?: guide
    val caption get() = shown?.caption ?: guideCaption
    val progress get() = if (roomName == UNNAMED) "Rendering the room…" else "Rendering $roomName…"

    internal companion object { const val UNNAMED = "Unnamed room" }
}

@OptIn(ExperimentalUuidApi::class)
/** "Render a room": a photo of a room on the plan, from a 3D guide the phone draws. Drawn by both apps. */
class RoomModel internal constructor(
    private val scope: CoroutineScope,
    private val worker: CoroutineDispatcher,
    private val plans: PlanModel,
    private val api: Api,
    private val images: ImageTools,
    private val fs: FileSystem,
    private val dir: Path,
    private val premiumLeft: () -> Int,
    private val onOut: () -> Unit,
    private val onSpent: () -> Unit,
) {
    private val _state = MutableStateFlow(RoomState())
    val state: StateFlow<RoomState> = _state.asStateFlow()
    private var floor: Floor? = null
    /** Which of the plan's floors that is. Rooms one above another may have the same key. */
    private var on = ""
    private fun kept(room: String?) = "$on/$room"
    private var views: List<RoomView> = emptyList()
    private var guide: ByteArray? = null
    private var unit = PlanUnit.FEET
    private var drawing: Job? = null
    private var rendering: Job? = null
    /** Until the app closes, by room. They're in the library too. */
    private val made = mutableMapOf<String, List<RoomRender>>()
    private var number = 0

    private val room get() = floor?.rooms?.find { it.key == _state.value.roomId }

    /** Walking through the floor in 3D, what's on screen is the first view to pick from; else a room is seen from its doorways and corners. */
    fun open() {
        val (plan, wall) = plans.forRooms() ?: return
        on = plans.onFloor
        start(plan, wall, plans.ownView())
    }

    /** Someone's own, and the room it's of. */
    private var own: Pair<String, RoomView>? = null

    internal fun start(plan: Plan, wall: Double, own: Pair<String, RoomView>? = null) {
        val f = Floor.of(plan, wall)
        floor = f
        unit = plan.unit
        _state.update { RoomState(open = true, rooms = f.rooms.map { r -> RoomChoice(r.key, r.name.ifEmpty { RoomState.UNNAMED }) }, styleId = it.styleId, rendering = it.rendering) }
        this.own = own?.takeIf { (key) -> f.rooms.any { it.key == key } }
        pick(this.own?.first ?: f.rooms.first().key)
        if (this.own != null) showGuide()
    }

    /** A render that's begun goes on, and will be in the library. */
    fun close() { drawing?.cancel(); _state.update { it.copy(open = false) } }

    fun pick(roomId: String) {
        val f = floor ?: return
        val r = f.rooms.find { it.key == roomId } ?: return
        views = listOfNotNull(own?.takeIf { it.first == r.key }?.second) + RoomViews.views(f, r)
        val about = RoomViews.facts(f, r)
        fun whole(v: Double) = jsRound(v).toLong()
        val windows = about.windows.size.let { if (it == 0) "" else ", $it window${if (it == 1) "" else "s"}" }
        val size = if (unit == PlanUnit.METRES) "${Measure.length(about.width, unit)} × ${Measure.length(about.depth, unit)}, ${Measure.areaOfFeet(about.area, unit)}" else "${whole(about.width)} × ${whole(about.depth)} ft, ${Measure.areaOfFeet(about.area, unit)}"
        val renders = made[kept(r.key)].orEmpty()
        _state.update {
            it.copy(roomId = r.key, facts = size + windows + r.finish.label.let { l -> if (l.isEmpty()) "" else ". $l" }, views = views.map { v -> RoomChoice(v.id, v.label) }, renders = renders, shown = renders.lastOrNull(), error = null)
        }
        look(views.firstOrNull())
    }

    fun stand(viewId: String) {
        if (_state.value.rendering) return
        _state.update { it.copy(shown = null) }
        look(views.find { it.id == viewId } ?: return)
    }

    fun style(styleId: String) { if (PlanCatalog.roomStyles.any { it.id == styleId }) _state.update { it.copy(styleId = styleId) } }
    fun showGuide() = _state.update { it.copy(shown = null) }
    fun show(render: RoomRender) = _state.update { it.copy(shown = render) }

    /** A tap on the map, in its own measure. */
    fun tapMap(x: Double, y: Double) {
        val f = floor ?: return
        if (_state.value.rendering) return
        val p = Pt(x, y)
        val near = max(f.span() / 30, 1.0)
        views.filter { distance(it.at, p) < near }.minByOrNull { distance(it.at, p) }?.let { return stand(it.id) }
        f.rooms.filter { inside(p, it.points) }.minByOrNull { abs(Floor.area(it.points)) }?.let { pick(it.key) }
    }

    private fun Floor.span() = Box.around(rooms.flatMap { it.points })!!.let { max(it.width, it.height) }

    private fun look(view: RoomView?) {
        val f = floor ?: return
        val r = room ?: return
        drawing?.cancel()
        guide = null
        _state.update { it.copy(viewId = view?.id, guide = null, guideCaption = view?.let { v -> "3D guide, ${v.label.replaceFirstChar(Char::lowercase)}" }.orEmpty(), map = map(f, r, view), error = null) }
        view ?: return
        drawing = scope.launch {
            val (jpeg, path) = withContext(worker) {
                val made = images.jpeg(RoomGuide(f, r, view).draw(), 90)
                number += 1
                made to made?.let { keep("guide-${number % 4}-$number.jpg", it) }
            }
            guide = jpeg
            _state.update { if (path == null) it.copy(error = "The 3D guide couldn’t be drawn.") else it.copy(guide = path) }
        }
    }

    private fun map(f: Floor, r: Floor.Space, view: RoomView?): PlanDrawing {
        val box = Box.around(f.rooms.flatMap { it.points })!!
        val span = max(box.width, box.height)
        val pad = span * 0.06
        val shapes = Sketch().apply {
            for (o in f.rooms) shape(o.points, if (o === r) 0xFFE0E7FF else 0xFFF3F4F6)
            for (w in f.walls) {
                val length = distance(w.a, w.b).let { if (it == 0.0) 1.0 else it }
                fun at(t: Double) = Pt(w.a.x + (w.b.x - w.a.x) * t / length, w.a.y + (w.b.y - w.a.y) * t / length)
                val thick = max(w.thickness, span / 220)
                var done = 0.0
                for ((s, e, type) in w.holes.map { Triple(max(0.0, it.position * length - it.width / 2), minOf(length, it.position * length + it.width / 2), it.type) }.sortedBy { it.first }) {
                    if (s > done) line(at(done), at(s), INK, thick)
                    if (type == "window") line(at(s), at(e), GLASS, thick * 0.35)
                    done = max(done, e)
                }
                if (done < length) line(at(done), at(length), INK, thick)
            }
            if (view != null) {
                val aim = atan2(view.look.y - view.at.y, view.look.x - view.at.x)
                val half = view.fov * PI / 360
                val reach = (span / 5).coerceIn(6.0, 14.0)
                val arc = Sketch.arc(view.at.x, view.at.y, reach, aim - half, half * 2)
                path(listOf(0.0, view.at.x, view.at.y, 1.0) + arc.drop(1) + 4.0, fill = 0x404F46E5)
                for (v in views) if (v !== view) circle(v.at.x, v.at.y, span / 60, 0xFFFFFFFF, ACCENT, span / 200)
                circle(view.at.x, view.at.y, span / 50, ACCENT, 0xFFFFFFFF, span / 250)
            }
        }.shapes
        return PlanDrawing(shapes, box.x - pad, box.y - pad, box.width + pad * 2, box.height + pad * 2)
    }

    /** One premium design, about a minute. */
    fun render() {
        val s = _state.value
        val f = floor ?: return
        val r = room ?: return
        val view = views.find { it.id == s.viewId } ?: return
        val photo = guide ?: return
        val style = PlanCatalog.roomStyles.first { it.id == s.styleId }
        if (s.rendering) return
        if (premiumLeft() < 1) { onOut(); return _state.update { it.copy(error = ArrangeModel.OUT_OF_TOKENS) } }
        val of = kept(r.key)
        _state.update { it.copy(rendering = true, shown = null, error = null) }
        rendering = scope.launch {
            try {
                // One key for one press: sent again, it's the same render.
                val key = Uuid.random().toHexString()
                val path = withContext(worker) {
                    val job = api.withPicture(null, { photo }) { ref -> api.startJob(JobRequest(key, ref, kind = JobRequest.ROOM_RENDER, premium = true, stylePrompt = style.prompt, roomBrief = RoomViews.brief(f, r, view), finishes = r.finish.brief.ifEmpty { null }, roomName = r.name.ifEmpty { null })) }
                    val done = api.awaitJob(job.id)
                    val picture = done.imageUrl?.takeIf { done.status == "succeeded" }?.let { api.download(it) } ?: throw ApiException(422, "FAILED", done.error?.message?.ifEmpty { null } ?: "The render came back empty. Try again.")
                    if (images.size(picture) == null) throw ApiException(null, "BAD_PICTURE", "The picture didn’t arrive whole. Please try again.")
                    keep("${name(r.name.ifEmpty { "room" })}-${name(style.name)}-${job.id.take(6)}.jpg", picture) ?: throw ApiException(null, "NO_SPACE", RedesignModel.NO_SPACE)
                }
                val new = RoomRender(path, path, "${style.name}, ${view.label.replaceFirstChar(Char::lowercase)}")
                made[of] = made[of].orEmpty() + new
                if (kept(_state.value.roomId) == of) _state.update { it.copy(renders = made.getValue(of), shown = new) }
            } catch (e: ApiException) {
                if (e.status == 402) onOut()
                _state.update { it.copy(error = if (e.status == 402) ArrangeModel.OUT_OF_TOKENS else "Render failed: ${e.message}") }
            } finally {
                _state.update { it.copy(rendering = false) }
                onSpent()
            }
        }
    }

    private fun name(of: String) = of.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').ifEmpty { "room" }

    private fun keep(name: String, bytes: ByteArray): String? = (dir / name).takeIf { writeWhole(fs, it) { bytes } }?.toString()

    internal suspend fun forget() {
        drawing?.cancelAndJoin()
        rendering?.cancelAndJoin()
        floor = null
        views = emptyList()
        own = null
        guide = null
        made.clear()
        _state.value = RoomState()
        withContext(worker) { try { fs.deleteRecursively(dir) } catch (_: IOException) { } }
    }

    private companion object {
        const val INK = 0xFF333333
        const val GLASS = 0xFF4A90A4
        const val ACCENT = 0xFF4F46E5
    }
}
