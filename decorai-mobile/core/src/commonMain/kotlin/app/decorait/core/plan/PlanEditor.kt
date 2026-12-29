package app.decorait.core.plan

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sign

/** What a touch on the plan does. */
enum class PlanTool(val label: String, val hint: String) {
    SELECT("Select", "Tap to select · drag to move · double-tap a room to name it"),
    WALL("Wall", "Tap two points to draw a wall, or drag · walls chain from the last corner"),
    ROOM("Room", "Drag to draw a rectangular room"),
    DOOR("Door", "Tap a wall to place a door · drag along it to set the width"),
    WINDOW("Window", "Tap a wall to place a window · drag along it to set the width"),
    GARAGE("Garage door", "Tap a wall to place a garage door · drag along it to set the width"),
    CURVE("Curve wall", "Tap two walls that meet at a corner, where the curve should begin and end"),
    STAIRS("Stairs", "Drag to place stairs"),
    LABEL("Label", "Tap anywhere to add a text label"),
}

/** Something picked on the plan. */
internal sealed interface Pick {
    val id: String

    data class OfWall(val wall: Wall) : Pick { override val id get() = wall.id }
    data class OfItem(val item: Item) : Pick { override val id get() = item.id }
    data class OfLabel(val label: Label) : Pick { override val id get() = label.id }
    data class OfOpening(val wall: Wall, val opening: Opening) : Pick { override val id get() = opening.id }
    data class OfFree(val opening: FreeOpening) : Pick { override val id get() = opening.id }
    data class OfPicture(val picture: RefImage) : Pick { override val id get() = picture.id }
}

/**
 * Drawing and changing a plan by touch: the web editor's tools
 * (src/floorPlanEditor.js), with room for a finger. Touches come in the
 * view's points; everything kept is in the plan's units.
 */
internal class PlanEditor {
    val plan = Plan()
    val snap = Snapping(plan)

    var tool = PlanTool.SELECT; private set
    /** The kind of door the Door tool places: whichever was last picked for it. */
    var doorToPlace = DoorKind.SWING
    val hint get() = if (tool == PlanTool.DOOR) tool.hint.replace("a door", doorToPlace.one) else tool.hint
    var picked: List<Pick> = emptyList(); private set
    /** Changed since it was last saved. */
    var unsaved = false
    /** Goes up whenever the plan itself changes, not just the view. */
    var revision = 0; private set

    val usualWall get() = plan.wallThickness
    private var thickened = -1
    /** The room a color of its own was just put in, and when. */
    private var painted: Pair<String, Int>? = null

    /** How high this floor's ceiling is, as typed (setCeiling in the web editor). Nothing typed is the usual. */
    fun raiseCeiling(text: String) {
        fun long(feet: Double) = Measure.length(feet, plan.unit)
        if (text.trim() == (if (plan.hasCeiling) long(plan.ceiling) else "")) return
        val typed = if (text.isBlank()) null else Measure.typedHeight(text, plan.unit, 30.0)
        if (text.isNotBlank() && (typed == null || typed == 0.0)) {
            said = if (plan.unit == PlanUnit.METRES) "Type a height like 2.7 or 270 cm." else "Type a height like 9 or 8' 6\"."
            return
        }
        remember()
        plan.raiseCeiling(typed?.coerceIn(CEILINGS))
        val now = plan.ceiling
        val low = (plan.walls.flatMap { it.openings } + plan.free).count { o -> heights(o.type, o.rest, Double.POSITIVE_INFINITY).let { it.tall + it.sill } > now + 0.001 }
        said = listOfNotNull(
            if (typed != null && abs(typed - now) > 0.001) "A ceiling can be ${long(CEILINGS.start)} to ${long(CEILINGS.endInclusive)} high, so it was set to ${long(now)}." else null,
            if (low > 0) "$low ${if (low == 1) "door or window is" else "doors and windows are"} too high for this ceiling, so ${if (low == 1) "it stops" else "they stop"} at it." else null,
        ).joinToString(" ").ifEmpty { null }
    }

    /** Sliding from one thickness to another is one step to undo. */
    fun thicken(to: Double) {
        if (to == plan.wallThickness) return
        if (revision != thickened) remember()
        plan.wallThickness = to
        unsaved = true
        revision += 1
        thickened = revision
    }

    /** What sizes are shown in. It's kept with the plan, but isn't something to undo. */
    fun measure(unit: PlanUnit) {
        if (unit == plan.unit) return
        plan.unit = unit
        revision += 1
        if (!plan.blank) unsaved = true
    }

    /** Which plan in the account this is: saving goes over it. No [id] until it's been saved. */
    class Kept(var id: String?, var name: String)
    var kept = Kept(null, "")

    // ── The view ────────────────────────────────────────────────────────────

    var zoom = 0.2; private set
    var panX = 0.0; private set
    var panY = 0.0; private set
    var viewWidth = 0.0; private set
    var viewHeight = 0.0; private set
    private var shown = false

    private val zooms get() = min(viewWidth, viewHeight).let { if (it <= 0) 0.05..20.0 else it / (200 * SCALE)..it / SCALE }
    fun toPlan(x: Double, y: Double) = Pt((x - panX) / zoom, (y - panY) / zoom)
    val middle get() = toPlan(viewWidth / 2, viewHeight / 2)

    fun setView(width: Double, height: Double) {
        if (width <= 0 || height <= 0 || width == viewWidth && height == viewHeight) return
        if (shown) { panX += (width - viewWidth) / 2; panY += (height - viewHeight) / 2 }
        viewWidth = width
        viewHeight = height
        if (!shown) { shown = true; fit() } else look(zoom)
    }

    /** Around everything on a floor. */
    private fun extent(plan: Plan) = Box.around(
        plan.walls.flatMap { it.path() } + plan.free.flatMap { listOf(it.start, it.end) } + plan.labels.map { Pt(it.x, it.y) } +
            plan.furniture.flatMap { listOf(Pt(it.x, it.y), Pt(it.x + it.width, it.y + it.height)) } + plan.pictures.flatMap { listOf(Pt(it.x, it.y), Pt(it.x + it.width, it.y + it.height)) },
    )

    /** All of the plan, or 50 feet of an empty one. */
    fun fit() {
        if (viewWidth <= 0) { shown = false; return }
        // An empty floor of several is looked at where the one beside it is.
        val box = extent(plan) ?: under?.let(::extent)
        if (box == null) { panX = 0.0; panY = 0.0; return look(min(viewWidth, viewHeight) / (50 * SCALE)) }
        val w = max(box.width, SCALE)
        val h = max(box.height, SCALE)
        look((min(viewWidth / w, viewHeight / h) * (if (viewWidth < 600) 0.75 else 0.85)).coerceIn(zooms))
        panX = (viewWidth - w * zoom) / 2 - box.x * zoom
        panY = (viewHeight - h * zoom) / 2 - box.y * zoom
    }

    private fun look(to: Double) {
        zoom = to
        snap.zoom = zoom
    }

    /** What's under [x], [y] stays there. */
    fun zoom(by: Double, x: Double = viewWidth / 2, y: Double = viewHeight / 2) {
        val at = toPlan(x, y)
        look((zoom * by).coerceIn(zooms))
        panX = x - at.x * zoom
        panY = y - at.y * zoom
    }

    fun pan(dx: Double, dy: Double) { panX += dx; panY += dy }

    // ── Undo ────────────────────────────────────────────────────────────────

    /** Undoing a Clear or an import goes back to saving over the plan it was. */
    private class Step(val state: JsonObject, val kept: Kept, /** The floor it changed, so undoing it shows where. */ val on: String)
    private val before = ArrayDeque<Step>()
    private val after = ArrayDeque<Step>()
    val canUndo get() = before.isNotEmpty()
    val canRedo get() = after.isNotEmpty()

    /** How it was before a change that's about to be made. */
    private fun remember(state: JsonObject = plan.save(), on: String = plan.shown) {
        before.addLast(Step(state, kept, on))
        if (before.size > 50) before.removeFirst()
        after.clear()
        unsaved = true
        revision += 1
    }

    fun undo() = step(before, after)
    fun redo() = step(after, before)

    private fun step(from: ArrayDeque<Step>, to: ArrayDeque<Step>) {
        stopDrawing()
        val step = from.removeLastOrNull() ?: return
        // Coming back the other way changes the same floor, if it's there by then.
        to.addLast(Step(plan.save(), kept, step.on.takeIf { id -> plan.levels.any { it.id == id } } ?: plan.shown))
        put(step.state, step.on)
        kept = step.kept
        unsaved = true
    }

    private fun put(state: JsonObject, on: String = plan.shown) {
        val ids = picked.map { it.id }.toSet()
        val unit = plan.unit
        plan.restore(state, on)
        plan.unit = unit
        lookUnder()
        picked = everything().filter { it.id in ids }
        revision += 1
    }

    /** Another plan, or none: there's nothing to undo in it. One that doesn't say has usual walls. */
    fun open(state: JsonObject?, kept: Kept = Kept(null, "")): Boolean {
        stopDrawing()
        if (!plan.restore(JsonObject(mapOf("wallThickness" to Plan.num(USUAL_WALL)) + (state ?: Plan.EMPTY)))) return false
        lookUnder()
        this.kept = kept
        picked = emptyList()
        before.clear()
        after.clear()
        unsaved = false
        revision += 1
        fit()
        return true
    }

    // ── Floors ──────────────────────────────────────────────────────────────

    /** Whether the next floor down is drawn faintly under this one. Under the lowest there's nothing, so that's lined up with the one above it. */
    var showsUnder = true
        set(on) { field = on; lookUnder() }
    var under: Plan? = null; private set

    private fun lookUnder() {
        val state = if (showsUnder && plan.several) (plan.below ?: plan.levels[1]).state else null
        under = state?.let { Plan().apply { restore(it); wallThickness = plan.wallThickness } }
        snap.beneath = under?.corners.orEmpty()
    }

    /** Looking isn't a change: there's nothing to undo or save. */
    /** Every floor, the lowest first, the one on screen as it is now. */
    fun allFloors(): List<Plan> = plan.levels.map { l -> l.state?.let { Plan().apply { restore(it); wallThickness = plan.wallThickness } } ?: plan }

    fun showFloor(id: String) {
        if (id == plan.shown) return
        leaveFloor()
        plan.show(id)
        arrive()
    }

    fun addFloor(above: Boolean, outside: Boolean) { leaveFloor(); remember(); plan.addLevel(above, outside); arrive(); if (plan.empty) fit() }

    fun nameFloor(name: String) {
        val to = name.trim().take(40)
        if (to.isEmpty() || to == plan.level.name) return
        remember()
        plan.nameLevel(to)
    }

    fun deleteFloor() { if (plan.several) { leaveFloor(); remember(); plan.dropLevel(); arrive() } }

    private fun leaveFloor() { stopDrawing(); picked = emptyList() }
    private fun arrive() { lookUnder(); revision += 1 }

    // ── What's picked ───────────────────────────────────────────────────────

    private fun everything(): List<Pick> = plan.walls.flatMap { w -> listOf(Pick.OfWall(w)) + w.openings.map { Pick.OfOpening(w, it) } } +
        plan.furniture.map { Pick.OfItem(it) } + plan.labels.map { Pick.OfLabel(it) } + plan.free.map { Pick.OfFree(it) } + plan.pictures.map { Pick.OfPicture(it) }

    val only get() = picked.singleOrNull()
    fun isPicked(id: String) = picked.any { it.id == id }

    fun use(tool: PlanTool) { stopDrawing(); this.tool = tool; if (tool != PlanTool.SELECT) picked = emptyList() }
    fun selectAll() { use(PlanTool.SELECT); picked = everything() }
    fun letGo() { picked = emptyList() }
    fun pick(id: String) { use(PlanTool.SELECT); picked = everything().filter { it.id == id } }

    /** The box around what's picked. Furniture counts as if it weren't turned, as on the web. */
    fun box(): Box? = Box.around(picked.flatMap { p ->
        when (p) {
            is Pick.OfWall -> p.wall.path()
            is Pick.OfItem -> listOf(Pt(p.item.x, p.item.y), Pt(p.item.x + p.item.width, p.item.y + p.item.height))
            is Pick.OfLabel -> listOf(Pt(p.label.x, p.label.y))
            is Pick.OfOpening -> p.wall.around(p.opening, usualWall).ends()
            is Pick.OfFree -> p.opening.around(usualWall).ends()
            is Pick.OfPicture -> listOf(Pt(p.picture.x, p.picture.y), Pt(p.picture.x + p.picture.width, p.picture.y + p.picture.height))
        }
    })

    private fun Box?.ends() = if (this == null) emptyList() else listOf(Pt(x, y), Pt(right, bottom))

    /** Where the frame around what's picked is drawn: its corners clockwise from the top left, and the knob that turns it. */
    class Frame(val corners: List<Pt>, val scales: Boolean, val stem: Pt, val knob: Pt?)

    fun frame(): Frame? {
        val item = (only as? Pick.OfItem)?.item
        val box = item?.let { Box(it.x, it.y, it.width, it.height) } ?: box() ?: return null
        val pad = 6 / zoom
        val at = listOf(Pt(box.x - pad, box.y - pad), Pt(box.right + pad, box.y - pad), Pt(box.right + pad, box.bottom + pad), Pt(box.x - pad, box.bottom + pad))
        val stem = Pt(box.x + box.width / 2, box.y - pad)
        val knob = Pt(stem.x, stem.y - KNOB / zoom)
        fun turn(p: Pt) = if (item == null) p else rotated(p, box.middle, item.rotation)
        val turns = picked.any { it is Pick.OfWall || it is Pick.OfItem || it is Pick.OfLabel }
        return Frame(at.map(::turn), picked.any { it is Pick.OfWall || it is Pick.OfLabel && picked.size > 1 || it is Pick.OfPicture }, turn(stem), if (turns) turn(knob) else null)
    }

    /** What a finger at [p] is on, nearest the top first. */
    private fun under(p: Pt): Pick? {
        val near = min(12 / zoom, FURTHEST)
        fun Item.covers(pad: Double) = rotated(p, middle, -rotation).let { it.x in x - pad..x + width + pad && it.y in y - pad..y + height + pad }
        plan.labels.asReversed().find { l -> abs(p.x - l.x) <= max(l.text.length * 4.0, near * 1.5) && abs(p.y - l.y + 5) <= max(12.0, near) }?.let { return Pick.OfLabel(it) }
        plan.furniture.layered().asReversed().find { it.covers(0.0) }?.let { return Pick.OfItem(it) }
        plan.free.asReversed().find { o -> toLine(p, o.start, o.end) <= max(near, usualWall) }?.let { return Pick.OfFree(it) }
        for (w in plan.walls) w.openings.find { o ->
            val s = w.spot(o)
            val dx = p.x - s.middle.x
            val dy = p.y - s.middle.y
            abs(dx * s.dy - dy * s.dx) <= max(near, w.thickness ?: usualWall) && abs(dx * s.dx + dy * s.dy) <= s.width / 2
        }?.let { return Pick.OfOpening(w, it) }
        wallNear(p, near)?.let { return Pick.OfWall(it) }
        plan.furniture.layered().asReversed().find { it.covers(near) }?.let { return Pick.OfItem(it) }
        return plan.pictures.asReversed().find { p.x in it.x..it.x + it.width && p.y in it.y..it.y + it.height }?.let { Pick.OfPicture(it) }
    }

    private fun wallNear(p: Pt, reach: Double, straight: Boolean = false): Wall? = plan.walls.filter { !straight || it.control == null }
        .map { it to it.path().zipWithNext { a, b -> toLine(p, a, b) }.min() }.filter { (w, d) -> d <= max(reach, (w.thickness ?: usualWall) / 2) }.minByOrNull { it.second }?.first

    // ── Touches ─────────────────────────────────────────────────────────────

    /** What the finger that's down is doing. */
    private sealed interface Doing {
        class Boxing(val from: Pt, var to: Pt) : Doing
        class Cornering(val corner: Corner) : Doing
        /** [from] is where the walls' corners were. */
        class Moving(val grab: Pt, val from: Map<Corner, Pt>, /** Where on a single piece of furniture it is. */ val on: Pt?) : Doing { var last = grab; var done = Pt(0.0, 0.0) }
        class Scaling(val east: Boolean, val south: Boolean, val box: Box, val at: Map<Any, Pt>, val sizes: Map<RefImage, Pt>) : Doing
        class TurningItem(val item: Item, val from: Double) : Doing
        class TurningAll(val about: Pt, var from: Double) : Doing
        class Placing(val began: Boolean) : Doing
        class Rectangle(val from: Pt, var to: Pt) : Doing
        data object Tapping : Doing
    }

    private var doing: Doing? = null
    /** Where the finger went down, in points and on the plan. */
    private var downX = 0.0
    private var downY = 0.0
    private var moved = false
    private var was: JsonObject? = null
    private var beneath: Pick? = null

    /** The wall being drawn starts here: at a corner, or where one will be. */
    private var wallStart: At? = null
    private class End(val at: Pt, val on: Pair<Wall, OnWall>?)
    private var openingStart: End? = null
    /** The door or window that lifting the finger puts on the wall, if there's room. */
    private var aimed: NewOpening? = null
    private var curveStart: Pair<Wall, Pt>? = null
    /** Where the finger, held by what's near, has the other end. */
    private var end: Pt? = null
    private var held: Snapping.Held? = null

    val drawing get() = wallStart != null || openingStart != null || curveStart != null

    fun stopDrawing() {
        wallStart = null
        openingStart = null
        curveStart = null
        end = null
        held = null
        snap.held = null
        snap.guides = emptyList()
        doing = null
        was = null
    }

    /** The walls whose ends are being moved, with their doors and windows as they were, and how far they've been taken of how far they're wanted. */
    private class Hold(val held: List<HeldOpenings>, val from: Map<Corner, Pt>) { var wanted = Pt(0.0, 0.0); var done = Pt(0.0, 0.0) }
    private var hold: Hold? = null
    /** Whether they've been told a wall can't get shorter, this drag. */
    private var stopped = false

    /** Moves the ends of walls as far as their doors and windows fit. [whole] are walls that move as they are, or null if all of them change. */
    private fun within(moving: Collection<Corner>, whole: Set<Wall>?, place: (Double, Hold) -> Unit): Pair<Double, Hold> {
        val h = hold ?: Hold(
            moving.flatMap { it.walls }.distinct().filter { w -> w.openings.isNotEmpty() && (whole == null || w !in whole && !(w.start in moving && w.end in moving)) }.map(::HeldOpenings),
            moving.associateWith { Pt(it.x, it.y) },
        ).also { hold = it }
        val share = moveWithin(h.held) { place(it, h) }
        if (share < 1 && !stopped) { stopped = true; said = "The wall can’t get any shorter: its doors and windows wouldn’t fit." }
        return share to h
    }

    /** The first change of a drag: undo takes all of it back. */
    private fun change() {
        if (was == null) { val state = plan.save(); was = state; remember(state) } else revision += 1
    }

    fun press(x: Double, y: Double) {
        downX = x
        downY = y
        moved = false
        hold = null
        stopped = false
        was = null
        val p = toPlan(x, y)
        doing = when (tool) {
            PlanTool.SELECT -> grab(p)
            PlanTool.WALL -> {
                val began = wallStart == null
                if (began) { wallStart = wallEnd(p).let { (at, corner) -> corner ?: at }; snap.held = null } else aimWall(p)
                Doing.Placing(began)
            }
            PlanTool.ROOM, PlanTool.STAIRS -> snap.rectangle(p, null).let { Doing.Rectangle(it, it) }
            PlanTool.DOOR, PlanTool.WINDOW, PlanTool.GARAGE -> {
                val began = openingStart == null
                if (began) openingStart = snap.opening(p).let { on -> End(on?.let { Pt(it.second.x, it.second.y) } ?: snap.freeOpening(p), on) } else aimOpening(p)
                // On a wall, a tap is enough: one of the usual size.
                if (began) aimed = openingStart?.on?.let { (wall, at) -> plan.standardOpening(wall, at.t, kind, doorToPlace) }
                Doing.Placing(began)
            }
            PlanTool.CURVE, PlanTool.LABEL -> Doing.Tapping
        }
    }

    private fun grab(p: Pt): Doing {
        val touch = min(HANDLE / zoom, FURTHEST * 1.5)
        frame()?.let { f ->
            val item = (only as? Pick.OfItem)?.item
            val box = box() ?: return@let
            val local = item?.let { rotated(p, it.middle, -it.rotation) } ?: p
            val small = min(box.width, box.height) * zoom < 60
            if (local !in box || !small && f.scales) {
                val turn = f.knob?.takeIf { distance(it, p) < touch }
                if (turn != null) return if (item != null) Doing.TurningItem(item, degrees(p.y - item.middle.y, p.x - item.middle.x) - item.rotation)
                else Doing.TurningAll(box.middle, degrees(p.y - box.middle.y, p.x - box.middle.x))
                if (f.scales) f.corners.indices.minBy { distance(f.corners[it], p) }.takeIf { distance(f.corners[it], p) < touch && box.width >= 1 && box.height >= 1 }?.let { i ->
                    val at = HashMap<Any, Pt>()
                    for (k in picked) when (k) {
                        is Pick.OfWall -> { at[k.wall.start] = Pt(k.wall.start.x, k.wall.start.y); at[k.wall.end] = Pt(k.wall.end.x, k.wall.end.y); k.wall.control?.let { at[k.wall] = it } }
                        is Pick.OfItem -> at[k.item] = Pt(k.item.x, k.item.y)
                        is Pick.OfLabel -> at[k.label] = Pt(k.label.x, k.label.y)
                        is Pick.OfPicture -> at[k.picture] = Pt(k.picture.x, k.picture.y)
                        else -> Unit
                    }
                    return Doing.Scaling(i == 1 || i == 2, i >= 2, box, at, picked.filterIsInstance<Pick.OfPicture>().associate { it.picture to Pt(it.picture.width, it.picture.height) })
                }
            }
        }
        beneath = under(p)
        // Anywhere in the frame moves all of it; a tap there picks what's beneath.
        val within = picked.size > 1 && box()?.let { p in it } == true || beneath != null && beneath in picked
        if (!within) {
            val on = beneath
            if (on == null || on is Pick.OfWall || on is Pick.OfPicture) cornerAt(p)?.let { picked = emptyList(); return Doing.Cornering(it) }
            if (on == null) { picked = emptyList(); return Doing.Boxing(p, p) }
            picked = listOf(on)
        }
        return moving(p)
    }

    /** A wall's own corner under the finger, leaving the middle of even a short wall to grab. */
    private fun cornerAt(p: Pt) = plan.corners.filter { c -> distance(c, p) < min(max(10.0, min(FINGER / zoom, FURTHEST)), (c.walls.minOfOrNull { distance(it.start, it.end) } ?: Double.MAX_VALUE) * 0.3) }.minByOrNull { distance(it, p) }

    private fun moving(p: Pt) = Doing.Moving(p, LinkedHashMap<Corner, Pt>().also { m -> for (k in picked) if (k is Pick.OfWall) for (c in listOf(k.wall.start, k.wall.end)) m[c] = Pt(c.x, c.y) }, (only as? Pick.OfItem)?.item?.let { Pt(p.x - it.x, p.y - it.y) })

    fun moveTo(x: Double, y: Double) {
        if (!moved && distance(x, y, downX, downY) < SLOP) return
        moved = true
        val p = toPlan(x, y)
        when (val d = doing) {
            is Doing.Boxing -> d.to = p
            is Doing.Cornering -> { change(); val to = if (snap.on) snap.drag(d.corner, p) else p; within(listOf(d.corner), emptySet()) { t, h ->
                val from = h.from.getValue(d.corner)
                d.corner.x = if (t == 1.0) to.x else from.x + (to.x - from.x) * t
                d.corner.y = if (t == 1.0) to.y else from.y + (to.y - from.y) * t
            } }
            is Doing.Moving -> { change(); drag(d, p) }
            is Doing.Scaling -> { change(); scale(d, p) }
            is Doing.TurningItem -> { change(); d.item.rotation = snap.turn(d.item, turned(degrees(p.y - d.item.middle.y, p.x - d.item.middle.x) - d.from)) }
            is Doing.TurningAll -> {
                change()
                val now = degrees(p.y - d.about.y, p.x - d.about.x)
                val by = (now - d.from).let { if (abs(it) > 180) it - 360 * sign(it) else it }
                d.from = now
                turn(by, d.about)
            }
            is Doing.Placing -> if (tool == PlanTool.WALL) aimWall(p) else aimOpening(p)
            is Doing.Rectangle -> d.to = snap.rectangle(p, d.from)
            Doing.Tapping, null -> Unit
        }
    }

    private fun drag(d: Doing.Moving, p: Pt) {
        val one = only
        when {
            one is Pick.OfItem && d.on != null -> { val to = snap.furniture(one.item, Pt(p.x - d.on.x, p.y - d.on.y)); one.item.x = to.x; one.item.y = to.y }
            d.from.isNotEmpty() && snap.on -> {
                val to = snap.walls(d.from, picked.mapNotNull { (it as? Pick.OfWall)?.wall }.toSet(), p.x - d.grab.x, p.y - d.grab.y)
                move(to.x - d.done.x, to.y - d.done.y)
                d.done = to
            }
            else -> move(p.x - d.last.x, p.y - d.last.y)
        }
        d.last = p
    }

    fun move(byX: Double, byY: Double) {
        var dx = byX
        var dy = byY
        val walls = pickedWalls()
        val ends = walls.flatMap { listOf(it.start, it.end) }.toSet()
        if (ends.isNotEmpty()) {
            if (doing == null) hold = null
            // What a stopped wall hasn't moved is kept, so that it's back under the finger when there's room.
            val wanted = (hold?.wanted ?: Pt(0.0, 0.0)).let { Pt(it.x + dx, it.y + dy) }
            val now = ends.associateWith { Pt(it.x, it.y) }
            val (share, h) = within(ends, walls) { t, h -> for (c in ends) h.from.getValue(c).let { c.x = it.x + wanted.x * t; c.y = it.y + wanted.y * t } }
            for ((c, at) in now) { c.x = at.x; c.y = at.y }
            if (h.held.isNotEmpty()) { dx = wanted.x * share - h.done.x; dy = wanted.y * share - h.done.y }
            h.wanted = wanted
            h.done = Pt(h.done.x + dx, h.done.y + dy)
        }
        for (c in ends) { c.x += dx; c.y += dy }
        for (w in walls) w.control?.let { w.control = Pt(it.x + dx, it.y + dy) }
        for (p in picked) when (p) {
            is Pick.OfItem -> { p.item.x += dx; p.item.y += dy }
            is Pick.OfLabel -> { p.label.x += dx; p.label.y += dy }
            is Pick.OfPicture -> { p.picture.x += dx; p.picture.y += dy }
            is Pick.OfFree -> { p.opening.start = Pt(p.opening.start.x + dx, p.opening.start.y + dy); p.opening.end = Pt(p.opening.end.x + dx, p.opening.end.y + dy) }
            is Pick.OfOpening, is Pick.OfWall -> Unit
        }
        for ((wall, on) in picked.filterIsInstance<Pick.OfOpening>().filter { it.wall !in walls }.groupBy { it.wall }) {
            slide(wall, on.map { it.opening }, dx, dy)
            // They aren't where they began any more.
            if (hold?.held?.any { it.wall === wall } == true) hold = null
        }
    }

    /** Along their wall, up to the next door or window. Those moved together go in turn, the one in front first. */
    private fun slide(wall: Wall, all: List<Opening>, dx: Double, dy: Double) {
        val line = CurvedLine(wall)
        val to = all.map { o ->
            val on = if (wall.control == null) wall.spot(o).middle else line.at(o.position)
            o to nearestOnWall(wall, Pt(on.x + dx, on.y + dy)).t
        }
        val ahead = to.sumOf { (o, t) -> t - o.position } > 0
        for ((o, t) in if (ahead) to.sortedByDescending { it.first.position } else to.sortedBy { it.first.position }) o.position = slid(wall, o, t, line)
    }

    private fun scale(d: Doing.Scaling, p: Pt) {
        val ax = if (d.east) d.box.x else d.box.right
        val ay = if (d.south) d.box.y else d.box.bottom
        val w = if (d.east) d.box.width else -d.box.width
        val h = if (d.south) d.box.height else -d.box.height
        // Never past the corner that stays, which would turn it inside out.
        val nw = if (d.east) max(p.x - ax, 5.0) else min(p.x - ax, -5.0)
        val nh = if (d.south) max(p.y - ay, 5.0) else min(p.y - ay, -5.0)
        val wanted = max(0.1, (abs(nw / w) + abs(nh / h)) / 2)
        val ends = d.at.keys.filterIsInstance<Corner>()
        val by = if (ends.isEmpty()) wanted else 1 + (wanted - 1) * within(ends, null) { t, _ ->
            val s = 1 + (wanted - 1) * t
            for ((thing, at) in d.at) if (thing is Corner) { thing.x = ax + (at.x - ax) * s; thing.y = ay + (at.y - ay) * s } else if (thing is Wall) thing.control = Pt(ax + (at.x - ax) * s, ay + (at.y - ay) * s)
        }.first
        for ((thing, at) in d.at) {
            val x = ax + (at.x - ax) * by
            val y = ay + (at.y - ay) * by
            when (thing) {
                is Corner -> { thing.x = x; thing.y = y }
                is Wall -> thing.control = Pt(x, y)
                is Item -> { thing.x = x; thing.y = y }
                is Label -> { thing.x = x; thing.y = y }
                is RefImage -> { thing.x = x; thing.y = y; val size = d.sizes.getValue(thing); thing.width = max(20.0, size.x * by); thing.height = max(20.0, size.y * by) }
            }
        }
    }

    private fun turn(degrees: Double, about: Pt) {
        var by = degrees
        val walls = pickedWalls()
        val ends = walls.flatMap { listOf(it.start, it.end) }.toSet()
        if (ends.isNotEmpty()) {
            if (doing == null) hold = null
            val wanted = (hold?.wanted?.x ?: 0.0) + by
            val now = ends.associateWith { Pt(it.x, it.y) }
            val (share, h) = within(ends, walls) { t, h -> for (c in ends) rotated(h.from.getValue(c), about, wanted * t).let { c.x = it.x; c.y = it.y } }
            for ((c, at) in now) { c.x = at.x; c.y = at.y }
            if (h.held.isNotEmpty()) by = wanted * share - h.done.x
            h.wanted = Pt(wanted, 0.0)
            h.done = Pt(h.done.x + by, 0.0)
        }
        for (c in ends) rotated(c, about, by).let { c.x = it.x; c.y = it.y }
        for (p in picked) when (p) {
            is Pick.OfWall -> p.wall.control?.let { p.wall.control = rotated(it, about, by) }
            is Pick.OfLabel -> rotated(p.label, about, by)
            is Pick.OfItem -> { val m = rotated(p.item.middle, about, by); p.item.x = m.x - p.item.width / 2; p.item.y = m.y - p.item.height / 2; p.item.rotation = turned(p.item.rotation + by) }
            else -> Unit
        }
    }

    private fun rotated(l: Label, about: Pt, by: Double) { val p = rotated(Pt(l.x, l.y), about, by); l.x = p.x; l.y = p.y }

    /** What lifting the finger asks for, if anything: words for a label at a place. */
    sealed interface Wants {
        class LabelAt(val at: Pt) : Wants
        /** A tap on a room, with nothing on it. */
        class TappedRoom(val room: Room) : Wants
    }

    fun lift(x: Double, y: Double): Wants? {
        val p = toPlan(x, y)
        val d = doing
        doing = null
        was = null
        try {
            when (d) {
                is Doing.Boxing -> if (moved) pickIn(d.from, p) else return plan.rooms().filter { inside(p, it.points) }.minByOrNull { it.area }?.let { Wants.TappedRoom(it) }
                is Doing.Cornering -> if (moved) { plan.settle(d.corner); revision += 1 } else picked = listOfNotNull(under(p))
                is Doing.Moving -> if (!moved) picked = listOfNotNull(beneath)
                is Doing.Placing -> if (tool == PlanTool.WALL) placeWall(p, d.began) else placeOpening(p, d.began)
                is Doing.Rectangle -> snap.rectangle(p, d.from).let { to ->
                    val state = plan.save()
                    if (tool == PlanTool.STAIRS) plan.addStairs(d.from, to)?.let { matchStairs(it); remember(state); use(PlanTool.SELECT); picked = listOf(Pick.OfItem(it)) } else if (plan.addRoom(d.from, to)) remember(state)
                }
                Doing.Tapping -> return if (tool == PlanTool.CURVE) { curve(p); null } else Wants.LabelAt(snap.grid(p))
                is Doing.Scaling, is Doing.TurningItem, is Doing.TurningAll, null -> Unit
            }
        } finally {
            snap.held = null
            snap.guides = emptyList()
            held = null
        }
        return null
    }

    /** The finger was the first of two, or something took over: as if it hadn't touched. */
    fun takeBack() {
        val d = doing
        doing = null
        was?.let { state -> before.removeLastOrNull(); put(state) }
        was = null
        if (d is Doing.Placing) {
            if (d.began) { wallStart = null; openingStart = null }
            end = null
        }
        held = null
        snap.held = null
        snap.guides = emptyList()
    }

    /** Whether or not the floor below is shown. */
    private fun matchStairs(stairs: Item) {
        val below = plan.below ?: return
        if (stairs.matchStairs(Plan().apply { restore(below.state!!) }.furniture, plan.furniture - stairs)) said = "These go down to ${below.name}, matching the stairs there."
    }

    private fun pickIn(a: Pt, b: Pt) {
        val box = Box(min(a.x, b.x), min(a.y, b.y), abs(a.x - b.x), abs(a.y - b.y))
        if (box.width < 5 && box.height < 5) return
        fun Box?.over() = this != null && x < box.right && right > box.x && y < box.bottom && bottom > box.y
        picked = everything().filter { p ->
            when (p) {
                is Pick.OfWall -> p.wall.path().zipWithNext().any { (from, to) -> box.touches(from, to) }
                is Pick.OfItem -> Box(p.item.x, p.item.y, p.item.width, p.item.height).over()
                is Pick.OfLabel -> p.label.let { Pt(it.x, it.y) } in box
                is Pick.OfOpening -> p.wall.around(p.opening, usualWall).over()
                is Pick.OfFree -> p.opening.around(usualWall).over()
                is Pick.OfPicture -> Box(p.picture.x, p.picture.y, p.picture.width, p.picture.height).over()
            }
        }
    }

    // ── Drawing ─────────────────────────────────────────────────────────────

    /** Where a wall's end goes, and the corner that's there if there is one. What's shown and what's drawn both come from here. */
    private fun wallEnd(p: Pt): Pair<Pt, Corner?> {
        val from = wallStart
        snap.guides = emptyList()
        held = if (snap.on) snap.magnet(p, from) else null
        held?.let { return Pt(it.x, it.y) to it.corner }
        return (if (!snap.on) p else if (from == null) snap.grid(p) else snap.line(from, p)) to null
    }

    private fun aimWall(p: Pt) { end = wallEnd(p).first }

    private fun placeWall(p: Pt, began: Boolean) {
        end = null
        if (began && !moved) return
        val from = wallStart ?: return
        val (at, corner) = wallEnd(p)
        if (distance(at, from) < 1) return
        // One step back takes the wall and its corners together.
        remember()
        plan.join(listOf(plan.addWall(from as? Corner ?: plan.addCorner(from), corner ?: plan.addCorner(at))))
        // The next one starts here, at the corner already in this spot if there was one.
        wallStart = plan.corners.find { distance(it, at) <= TOUCH }
    }

    private fun openingEnd(p: Pt): End {
        val from = openingStart ?: return End(p, null)
        val wall = from.on?.first
        val on = snap.opening(p, wall)
        // One begun on a wall stays on it, wherever the finger goes.
        if (wall != null) (if (on?.first === wall) on else wall to nearestOnWall(wall, p)).let { return End(Pt(it.second.x, it.second.y), it) }
        val at = on?.let { Pt(it.second.x, it.second.y) } ?: snap.freeOpening(p)
        return End(if (snap.on) snap.line(from.at, at) else at, null)
    }

    private fun aimOpening(p: Pt) {
        val to = openingEnd(p)
        end = to.at
        aimed = openingStart?.on?.let { (wall, a) -> openingBetween(wall, a.t, to.on!!.second.t, kind) }
    }

    private val kind get() = tool.name.lowercase()

    private fun asPicked(): Map<String, JsonElement> = if (tool == PlanTool.DOOR) doorToPlace.into(emptyMap()) else emptyMap()

    private fun placeOpening(p: Pt, began: Boolean) {
        end = null
        val from = openingStart ?: return
        if (from.on != null) {
            if (moved) aimOpening(p)
            end = null
            openingStart = null
            val made = aimed ?: run { said = "No room for ${if (tool == PlanTool.DOOR) doorToPlace.one else "a ${tool.label.lowercase()}"} here."; return }
            aimed = null
            remember()
            from.on.first.openings += Opening(Plan.newId(kind), kind, made.position, made.width, rest = asPicked())
            return
        } else {
            if (began && !moved) return
            val to = openingEnd(p)
            if (distance(from.at, to.at) < 1) return
            remember()
            plan.free += FreeOpening(Plan.newId(kind), kind, from.at, to.at, rest = asPicked())
        }
        openingStart = null
    }

    private fun curve(p: Pt) {
        val wall = wallNear(p, min(FINGER / zoom, FURTHEST), straight = true) ?: return
        val at = onWall(wall, p)?.let { Pt(it.x, it.y) } ?: return
        val (first, from) = curveStart ?: return run { curveStart = wall to at }
        if (first === wall) return
        val shared = plan.shared(first, wall) ?: return run { curveStart = wall to at }
        curveStart = null
        val a = Pt(from.x - shared.x, from.y - shared.y)
        val b = Pt(at.x - shared.x, at.y - shared.y)
        if (abs(a.x * b.y - a.y * b.x) < 0.02 * distance(from, shared) * distance(at, shared)) {
            said = "These two walls are in a straight line, so there’s no corner to round."
            return
        }
        remember()
        val made = plan.round(first, from, wall, at, shared)
        fun some(list: List<Opening>) = list.singleOrNull()?.let { "the ${sortOf(it)}" } ?: "${list.size} doors and windows"
        val changes = listOfNotNull(
            if (made.lost.isEmpty()) null else "there was no room for ${some(made.lost)}",
            if (made.narrowed.isEmpty()) null else "${some(made.narrowed)} had to be made narrower",
        )
        if (changes.isNotEmpty()) said = "The corner is rounded, but ${changes.joinToString(", and ")}. Undo puts it back."
    }

    private fun sortOf(o: Opening) = when {
        o.type == "garage" -> "garage door"
        o.type == "door" && o.kind == DoorKind.OPEN -> "opening"
        else -> o.type
    }

    /** Something to tell them about what they just did. */
    private var said: String? = null
    fun toSay() = said.also { said = null }

    // ── Changing what's picked ──────────────────────────────────────────────

    fun delete() {
        if (picked.isEmpty()) return
        remember()
        val ids = picked.map { it.id }.toSet()
        for (w in plan.walls) if (w.openings.any { it.id in ids }) w.openings = w.openings.filter { it.id !in ids }
        val gone = plan.walls.filter { it.id in ids }.toSet()
        plan.walls -= gone
        val touched = gone.flatMap { listOf(it.start, it.end) }.toSet()
        for (c in touched) c.walls -= gone
        plan.corners -= touched.filter { it.walls.isEmpty() }.toSet()
        plan.furniture = plan.furniture.filter { it.id !in ids }
        plan.labels = plan.labels.filter { it.id !in ids }
        plan.free = plan.free.filter { it.id !in ids }
        plan.pictures = plan.pictures.filter { it.id !in ids }
        plan.dropLostNames()
        picked = emptyList()
    }

    private sealed interface Copied { class OfItem(val item: Item) : Copied; class OfLabel(val label: Label) : Copied }
    private var copied: List<Copied> = emptyList()
    val canPaste get() = copied.isNotEmpty()
    /** Only furniture and labels copy. */
    val canCopy get() = picked.any { it is Pick.OfItem || it is Pick.OfLabel }

    fun copy() { if (canCopy) copied = picked.mapNotNull { p -> (p as? Pick.OfItem)?.item?.let { Copied.OfItem(it.copied(0.0)) } ?: (p as? Pick.OfLabel)?.label?.let { Copied.OfLabel(it.copied(0.0)) } } }

    private fun Item.copied(by: Double) = Item(Plan.newId("furniture"), typeId, name, x + by, y + by, width, height, rotation, direction, rest)
    private fun Label.copied(by: Double) = Label(Plan.newId("label"), x + by, y + by, text, rest)

    fun paste() {
        if (copied.isEmpty()) return
        remember()
        use(PlanTool.SELECT)
        // A little further each time, so none hides another.
        copied = copied.map { when (it) { is Copied.OfItem -> Copied.OfItem(it.item.copied(20.0)); is Copied.OfLabel -> Copied.OfLabel(it.label.copied(20.0)) } }
        picked = copied.map { c ->
            when (c) {
                is Copied.OfItem -> c.item.copied(0.0).let { plan.furniture += it; Pick.OfItem(it) }
                is Copied.OfLabel -> c.label.copied(0.0).let { plan.labels += it; Pick.OfLabel(it) }
            }
        }
    }

    fun duplicate() { if (canCopy) { copy(); paste() } }

    fun mirror() {
        if (!canCopy) return
        val items = picked.mapNotNull { (it as? Pick.OfItem)?.item }
        val labels = picked.mapNotNull { (it as? Pick.OfLabel)?.label }
        val axis = (min(items.minOfOrNull { it.x } ?: Double.MAX_VALUE, labels.minOfOrNull { it.x } ?: Double.MAX_VALUE) + max(items.maxOfOrNull { it.x + it.width } ?: -Double.MAX_VALUE, labels.maxOfOrNull { it.x } ?: -Double.MAX_VALUE)) / 2
        remember()
        for (i in items) { i.x = 2 * axis - (i.x + i.width / 2) - i.width / 2; i.rotation = (360 - i.rotation) % 360 }
        for (l in labels) l.x = 2 * axis - l.x
    }

    /** Whether a picked wall shares a corner with one that isn't. */
    val canDetach get() = pickedWalls().let { walls -> walls.any { w -> listOf(w.start, w.end).any { c -> c.walls.any { it !in walls } } } }
    private fun pickedWalls() = picked.mapNotNull { (it as? Pick.OfWall)?.wall }.toSet()

    fun detach() {
        if (!canDetach) return
        remember()
        val walls = pickedWalls()
        for (c in walls.flatMap { listOf(it.start, it.end) }.toSet()) {
            if (c.walls.all { it in walls }) continue
            val own = plan.addCorner(c)
            for (w in c.walls.filter { it in walls }) {
                if (w.start === c) w.start = own
                if (w.end === c) w.end = own
                c.walls -= w
                own.walls += w
            }
        }
    }

    fun turnBy(degrees: Double) {
        val item = (only as? Pick.OfItem)?.item
        val box = box() ?: return
        remember()
        if (item != null) item.rotation = turned(item.rotation + degrees) else turn(degrees, box.middle)
    }

    /** In feet; null leaves it. */
    fun resize(width: Double?, depth: Double?, rotation: Double?) {
        fun Double?.ok() = this != null && isFinite() && this > 0
        when (val p = only) {
            is Pick.OfItem -> {
                remember()
                if (width.ok()) p.item.width = (width!! * SCALE).coerceAtMost(LARGEST)
                if (depth.ok()) p.item.height = (depth!! * SCALE).coerceAtMost(LARGEST)
                if (rotation != null && rotation.isFinite()) p.item.rotation = turned(rotation)
            }
            is Pick.OfOpening -> if (width.ok()) {
                remember()
                val wanted = max(SCALE, width!! * SCALE)
                val to = widened(p.wall, p.opening, wanted)
                p.opening.width = to.width
                p.opening.position = to.position
            }
            is Pick.OfFree -> if (width.ok()) {
                remember()
                p.opening.widen(max(SCALE, min(width!! * SCALE, LARGEST)))
            }
            else -> Unit
        }
    }

    /** About its middle. */
    private fun FreeOpening.widen(to: Double) {
        val length = distance(start, end).let { if (it == 0.0) 1.0 else it }
        val m = Pt((start.x + end.x) / 2, (start.y + end.y) / 2)
        val dx = (end.x - start.x) / length * to / 2
        val dy = (end.y - start.y) / length * to / 2
        start = Pt(m.x - dx, m.y - dy)
        end = Pt(m.x + dx, m.y + dy)
    }

    /** The door or window that's picked, if that's all there is. */
    val hole: Hole? get() = when (val p = only) { is Pick.OfOpening -> p.opening; is Pick.OfFree -> p.opening; else -> null }

    fun turnInto(kind: DoorKind) {
        if (hole?.type != "door" || hole?.kind == kind) return
        remember()
        when (val p = only) {
            is Pick.OfOpening -> plan.turnInto(kind, p.wall, p.opening)
            is Pick.OfFree -> p.opening.run {
                rest = kind.into(rest)
                val now = distance(start, end)
                kind.widthFor(now, plan.unit).let { if (it != now) widen(it) }
            }
            else -> Unit
        }
    }

    /**
     * How tall the picked door or window is, or how far off the floor it starts if [sill], in feet; null is the usual.
     * It all has to be under the ceiling.
     */
    fun raise(feet: Double?, sill: Boolean) {
        val hole = hole ?: return
        val key = if (sill) "sill" else "height"
        val now = heights(hole.type, hole.rest, plan.ceiling)
        val usual = heights(hole.type, hole.rest - key, plan.ceiling).let { if (sill) it.sill else it.tall }
        val other = if (sill) now.tall else now.sill
        val most = plan.ceiling - other
        var to = feet
        if ((feet ?: usual) > most + 0.001) {
            fun long(v: Double) = Measure.length(v, plan.unit)
            val why = if (hole.type != "window") "" else if (sill) " and this is ${long(other)} tall" else " and this starts ${long(other)} off the floor"
            said = "The ceiling is ${long(plan.ceiling)} high$why, so it was set to ${long(most)}."
            to = most
        } else if (to != null && !sill) to = max(LEAST_HEIGHT, to)
        remember()
        hole.rest = hole.rest - key + listOfNotNull(to?.let { key to Plan.num(it * SCALE) })
    }

    /** Which side a door's hinge is on. */
    fun reverseDoor() = when (val p = only) {
        is Pick.OfOpening -> { remember(); p.opening.swingRight = !p.opening.swingRight }
        is Pick.OfFree -> { remember(); p.opening.swingRight = !p.opening.swingRight }
        else -> Unit
    }

    /** Which side of the wall it opens to. */
    fun invertDoor() = when (val p = only) {
        is Pick.OfOpening -> { remember(); p.opening.swingInvert = !p.opening.swingInvert }
        is Pick.OfFree -> { remember(); p.opening.swingInvert = !p.opening.swingInvert }
        else -> Unit
    }

    fun flipStairs() { (only as? Pick.OfItem)?.item?.takeIf { it.typeId == Plan.STAIRS }?.let { remember(); it.direction = if (it.direction == "down") "up" else "down" } }

    fun rename(text: String) { (only as? Pick.OfLabel)?.label?.let { if (text.isNotBlank() && text != it.text) { remember(); it.text = text.trim() } } }

    // ── Adding ──────────────────────────────────────────────────────────────

    /** In the middle of what's on the screen. */
    fun addFurniture(type: String, name: String, width: Double, height: Double, rest: Map<String, JsonElement>) {
        val item = Item(Plan.newId("furniture"), type, name, 0.0, 0.0, width * SCALE, height * SCALE, rest = rest)
        val at = snap.furniture(item, middle)
        item.x = at.x
        item.y = at.y
        remember()
        use(PlanTool.SELECT)
        plan.furniture += item
        picked = listOf(Pick.OfItem(item))
    }

    fun addLabel(text: String, at: Pt) {
        if (text.isBlank()) return
        remember()
        plan.labels += Label(Plan.newId("label"), at.x, at.y, text.trim())
    }

    fun nameRoom(room: Room, name: String) {
        remember()
        plan.nameRoom(room, name)
    }

    /** Its [part], "floor" or "wall", is [to] now; null is none. A color of one's own changes as it's picked: all of that is one step to undo. */
    fun finishRoom(room: Room, part: String, to: String?) {
        val was = plan.roomFinishes[room.key] as? JsonObject ?: JsonObject(emptyMap())
        if ((was[part] as? JsonPrimitive)?.contentOrNull?.ifEmpty { null } == to) return
        val own = to?.startsWith("#") == true
        if (!own || painted != room.key to revision) remember()
        put(room, JsonObject(was - part + listOfNotNull(to?.let { part to JsonPrimitive(it) })))
        unsaved = true
        revision += 1
        painted = if (own) room.key to revision else null
    }

    /** Every room on this floor gets the floor and walls of this one. */
    fun finishLike(room: Room) {
        val finish = plan.roomFinishes[room.key] as? JsonObject ?: return
        remember()
        for (r in plan.rooms()) put(r, finish)
        revision += 1
    }

    private fun put(room: Room, finish: JsonObject) {
        plan.roomFinishes = plan.roomFinishes - room.key + if (listOf("floor", "wall").all { (finish[it] as? JsonPrimitive)?.contentOrNull.isNullOrEmpty() }) emptyMap() else mapOf(room.key to finish)
    }

    fun addPicture(dataUrl: String, width: Int, height: Int, rest: Map<String, JsonElement>) {
        // As much of the screen as it can fill, but never a dollhouse.
        var by = min(viewWidth * 0.9 / zoom / width, viewHeight * 0.9 / zoom / height)
        by = max(by, 10 * SCALE / min(width, height))
        val r = RefImage(Plan.newId("ref-image"), dataUrl, 0.0, 0.0, width * by, height * by, 0.5, rest = rest)
        remember()
        plan.pictures += r
        use(PlanTool.SELECT)
        picked = listOf(Pick.OfPicture(r))
        center(r)
    }

    private fun center(r: RefImage) { val m = middle; r.x = m.x - r.width / 2; r.y = m.y - r.height / 2 }
    fun centerPicture() { (only as? Pick.OfPicture)?.let { remember(); center(it.picture) } }
    fun fade(opacity: Double) { (only as? Pick.OfPicture)?.let { it.picture.opacity = opacity.coerceIn(0.0, 1.0); unsaved = true; revision += 1 } }
    fun snapTo(id: String, snaps: Snaps) { plan.pictures.find { it.id == id }?.let { it.snaps = snaps; unsaved = true; revision += 1 } }

    /** One step to undo, whatever [how] does. */
    fun change(how: (Plan) -> Unit) { remember(); how(plan); revision += 1 }

    /**
     * All of this floor at once, with one step to undo; without a [state], nothing on it. If it's the only one,
     * what's saved next is a new plan, not a new version of this one.
     */
    fun replace(state: JsonObject? = null) {
        leaveFloor()
        change { if (state == null) it.clearShown() else it.replaceShown(state) }
        if (!plan.several) kept = Kept(null, kept.name)
    }

    // ── For drawing ─────────────────────────────────────────────────────────

    /** What's being drawn or dragged right now. */
    class Preview(
        val line: Pair<At, At>? = null, val opening: Boolean = false, val curve: Pt? = null, val rectangle: Pair<Pt, Pt>? = null, val marquee: Pair<Pt, Pt>? = null,
        val held: Snapping.Held? = null, val guides: List<Pair<Snapping.Guide, Pt>> = emptyList(), val corner: Corner? = null,
    )

    fun preview(): Preview {
        val d = doing
        val to = end ?: (d as? Doing.Rectangle)?.to ?: (d as? Doing.Moving)?.last
        val from = wallStart ?: openingStart?.at
        val on = openingStart?.on?.first?.let { wall -> aimed?.let { wall.spot(Opening("", kind, it.position, it.width)) } }
        return Preview(
            // The end by the finger comes last: its width is shown there.
            line = on?.let { s -> if (end?.let { distance(it, s.a) < distance(it, s.b) } == true) s.b to s.a else s.a to s.b } ?: from?.let { it to (if (openingStart?.on != null) it else end ?: it) }, opening = openingStart != null, curve = curveStart?.second,
            rectangle = (d as? Doing.Rectangle)?.let { it.from to it.to }, marquee = (d as? Doing.Boxing)?.takeIf { moved }?.let { it.from to it.to },
            held = held, guides = if (to == null) emptyList() else snap.guides.map { it to to }, corner = (d as? Doing.Cornering)?.corner?.takeIf { moved },
        )
    }

    private companion object {
        /** In points: how far off a finger is, where a handle can be grabbed, how far up the knob is, and how far still counts as a tap. */
        const val FINGER = 14.0
        const val HANDLE = 24.0
        const val KNOB = 34.0
        const val SLOP = 6.0
        /** Two feet: reach doesn't grow past this, however far out it's zoomed. */
        const val FURTHEST = 100.0
        const val LARGEST = 200 * SCALE
    }
}
