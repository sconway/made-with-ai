package app.decorait.core.wood

import kotlinx.serialization.json.JsonObject
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.round

/** The arrows or rings on what's picked. */
enum class Handles { NONE, MOVE, TURN }

/** Where picked boards line up. */
enum class AlignTo { MIN, CENTER, MAX }

/** The boards, what's picked, and what a finger does to them. Undoing goes back a whole drag. */
internal class WoodEditor {
    private class Was(val boards: List<Board>, val picked: Set<Int>)
    private sealed interface Doing {
        /** Turns the view; a tap lets go. */
        class Looking(var x: Double, var y: Double) : Doing
        class Dragging(val ids: Set<Int>, val before: Was, val from: V3, val single: Boolean) : Doing
        class Pulling(val axis: WoodAxis, val before: Was, val about: V3, val start: Double) : Doing
        class Turning(val axis: WoodAxis, val before: Was, val about: V3, val angle: (Double, Double) -> Double?, val start: Double, var last: Double, var total: Double = 0.0) : Doing
    }

    var boards = emptyList<Board>(); private set
    var picked = emptySet<Int>(); private set
    var camera = Camera(); private set
    var handles = Handles.NONE
    var snaps = true
    /** Each tap picks one more. */
    var several = false
    var unsaved = false
    /** Changes with every change to the boards. */
    var revision = 0; private set
    private var past = listOf<Was>()
    private var future = listOf<Was>()
    private var copied = listOf<Board>()
    private var doing: Doing? = null
    private var downX = 0.0
    private var downY = 0.0
    private var moved = false
    private var view: Camera? = null

    val canUndo get() = past.isNotEmpty()
    val canRedo get() = future.isNotEmpty()
    val canPaste get() = copied.isNotEmpty()
    val chosen get() = boards.filter { it.id in picked }
    val only get() = chosen.singleOrNull()
    /** The axis being turned about, and how far, for the badge. */
    val turning get() = (doing as? Doing.Turning)?.let { it.axis to (it.total.let { t -> snapTurn(t) }) }
    val held get() = when (val d = doing) { is Doing.Pulling -> d.axis; is Doing.Turning -> d.axis; else -> null }

    fun open(state: JsonObject?): Boolean {
        val read = if (state == null) emptyList() else BoardFile.read(state) ?: return false
        boards = read
        picked = emptySet()
        past = emptyList()
        future = emptyList()
        doing = null
        several = false
        handles = Handles.NONE
        unsaved = false
        revision++
        look()
        return true
    }

    // ── Changing the boards ─────────────────────────────────────────────────

    private fun now() = Was(boards, picked)
    private fun remember(was: Was) {
        past = (past + was).takeLast(HISTORY)
        future = emptyList()
        unsaved = true
    }
    private fun put(all: List<Board>, chosen: Set<Int> = picked) { boards = all; picked = chosen.filterTo(mutableSetOf()) { id -> all.any { it.id == id } }; revision++ }
    private fun change(all: List<Board>, chosen: Set<Int> = picked) { remember(now()); put(all, chosen) }
    private fun each(how: (Board) -> Board) = change(boards.map { if (it.id in picked) how(it) else it })

    fun undo() { val was = past.lastOrNull() ?: return; past = past.dropLast(1); future = future + now(); put(was.boards, was.picked); unsaved = true }
    fun redo() { val was = future.lastOrNull() ?: return; future = future.dropLast(1); past = past + now(); put(was.boards, was.picked); unsaved = true }

    fun add(type: Lumber?) = BoardFile.run { if (type == null) board(boards) else board(boards, type.length, type.width, type.thickness, type.color) }.let { change(boards + it, setOf(it.id)); if (!seen(it.bounds)) look() }
    /** All of it is on the screen. An 8 foot board isn't, on a phone, from where the web looks. */
    private fun seen(b: Bounds) = listOf(b.min, b.max, V3(b.min.x, b.min.y, b.max.z), V3(b.max.x, b.min.y, b.min.z)).all { p -> camera.see(p)?.let { (x, y) -> x in 0.0..camera.width && y in 0.0..camera.height } == true }
    fun clear() = change(emptyList(), emptySet())
    fun delete() { if (picked.isNotEmpty()) change(boards.filter { it.id !in picked }, emptySet()) }
    fun copy() { if (picked.isNotEmpty()) copied = chosen }

    fun paste() = added(copied.map { it.moved(V3(6.0, 0.0, 6.0)) })?.let { (all, ids) -> change(all, ids) }

    private fun added(new: List<Board>): Pair<List<Board>, Set<Int>>? {
        if (new.isEmpty()) return null
        var id = boards.maxOfOrNull { it.id } ?: 0
        val made = new.map { it.copy(id = ++id) }
        return boards + made to made.map { it.id }.toSet()
    }

    /** What's picked, [count] times in a row, [spacing] inches from middle to middle. */
    fun repeat(count: Int, spacing: Double, axis: WoodAxis) {
        val n = min(count, MOST_COPIES)
        if (n < 2 || spacing == 0.0) return
        added(chosen.flatMap { b -> (1 until n).map { i -> b.moved(axis.way * (spacing * i)) } })?.let { (all, ids) -> change(all, picked + ids) }
    }

    fun align(axis: WoodAxis, to: AlignTo) {
        val all = chosen
        if (all.size < 2) return
        val low = all.minOf { it.bounds.min[axis] }
        val high = all.maxOf { it.bounds.max[axis] }
        each { b -> b.moved(axis.way * when (to) { AlignTo.MIN -> low - b.bounds.min[axis]; AlignTo.MAX -> high - b.bounds.max[axis]; AlignTo.CENTER -> (low + high) / 2 - b.bounds.middle[axis] }) }
    }

    /** The same gap between each two; the outer ones stay. */
    fun spread(axis: WoodAxis) {
        val all = chosen.sortedBy { it.bounds.middle[axis] }
        if (all.size < 3) return
        val sizes = all.map { it.bounds.max[axis] - it.bounds.min[axis] }
        var at = all.first().bounds.min[axis]
        val gap = (all.last().bounds.max[axis] - at - sizes.sum()) / (all.size - 1)
        val by = all.mapIndexed { i, b -> (b.id to at - b.bounds.min[axis]).also { at += sizes[i] + gap } }.toMap()
        each { it.moved(axis.way * by.getValue(it.id)) }
    }

    /** Puts what's picked down on the floor, together. */
    fun ground() { val low = chosen.minOfOrNull { it.bounds.min.y } ?: return; if (abs(low) > 1e-9) each { it.moved(V3(0.0, -low, 0.0)) } }

    /** New sizes for the one picked. On the floor it stays on the floor, and standing it another way puts it there. */
    fun shape(length: Double? = null, width: Double? = null, thickness: Double? = null, standing: Standing? = null) {
        val b = only ?: return
        val new = b.copy(length = length ?: b.length, width = width ?: b.width, thickness = thickness ?: b.thickness, standing = standing ?: b.standing)
        if (new == b) return
        val onFloor = new.standing != b.standing || abs(b.at.y - b.rest) < 0.01
        each { if (onFloor) new.copy(at = new.at.with(WoodAxis.Y, new.rest)) else new }
    }

    fun place(at: V3) { if (only != null && only?.at != at) each { it.copy(at = at) } }
    fun angle(angles: V3) { if (only != null && only?.angles != angles) each { it.copy(angles = angles) } }

    // ── Picking ─────────────────────────────────────────────────────────────

    fun pick(ids: Set<Int>) { picked = ids.filterTo(mutableSetOf()) { id -> boards.any { it.id == id } } }
    fun toggle(id: Int) = pick(if (id in picked) picked - id else picked + id)

    /** The board under a finger, or just beside it: they can be thin. */
    private fun under(x: Double, y: Double): Pair<Board, V3>? {
        for (reach in listOf(0.0, 7.0, 14.0)) {
            for (k in 0 until if (reach == 0.0) 1 else 8) {
                val ray = camera.ray(x + reach * kotlin.math.cos(k * kotlin.math.PI / 4), y + reach * kotlin.math.sin(k * kotlin.math.PI / 4))
                val near = boards.mapNotNull { b -> ray.meets(b)?.let { b to it } }.minByOrNull { it.second } ?: continue
                return near.first to ray.at(near.second)
            }
        }
        return null
    }

    // ── Fingers ─────────────────────────────────────────────────────────────

    fun size(width: Double, height: Double) {
        if (width <= 0 || height <= 0) return
        val first = camera.width == 1.0
        // The boards stay as large as they were.
        camera = camera.copy(width = width, height = height, away = if (first) camera.away else camera.away * height / camera.height)
        if (first) return look()
        // What's picked isn't left behind the panel that came up for it.
        if (picked.isNotEmpty()) camera.see(pivot())?.let { (_, y) -> if (y > height - ROOM) camera = camera.pan(0.0, height - ROOM - y) }
    }
    fun look() { camera = camera.home(boards.map { it.bounds }.reduceOrNull(Bounds::and)) }
    fun pinch(by: Double, dx: Double, dy: Double) { camera = camera.pan(dx, dy).zoom(by) }
    fun zoom(by: Double) { camera = camera.zoom(by) }

    fun press(x: Double, y: Double) {
        downX = x
        downY = y
        moved = false
        view = camera
        doing = grabbed(x, y) ?: under(x, y)?.takeIf { !several }?.let { (b, at) ->
            if (b.id !in picked) picked = setOf(b.id)
            Doing.Dragging(picked, now(), at, picked.size == 1)
        } ?: Doing.Looking(x, y)
    }

    fun moveTo(x: Double, y: Double) {
        val d = doing ?: return
        if (!moved) {
            if (hypot(x - downX, y - downY) < SLOP) return
            moved = true
            when (d) { is Doing.Dragging -> remember(d.before); is Doing.Pulling -> remember(d.before); is Doing.Turning -> remember(d.before); is Doing.Looking -> Unit }
        }
        when (d) {
            is Doing.Looking -> { camera = camera.orbit(x - d.x, y - d.y); d.x = x; d.y = y }
            is Doing.Dragging -> {
                val to = camera.ray(x, y).meets(d.from, WoodAxis.Y.way)?.takeIf { (it - camera.eye).length < FARTHEST } ?: return
                move(d.before, V3(to.x - d.from.x, 0.0, to.z - d.from.z), if (d.single) WoodAxis.entries else emptyList())
            }
            is Doing.Pulling -> {
                val t = along(d.axis, d.about, x, y) ?: return
                // On quarter inches, as the web's arrows go; up and down, that's how high its underside is, so it can get back to the floor.
                val base = if (d.axis == WoodAxis.Y) d.before.boards.filter { it.id in picked }.minOf { it.bounds.min.y } else d.about[d.axis]
                val by = round((base + t - d.start) / QUARTER) * QUARTER - base
                move(d.before, d.axis.way * by, if (picked.size == 1) listOf(d.axis) else emptyList())
            }
            is Doing.Turning -> {
                val a = d.angle(x, y) ?: return
                var by = a - d.last
                while (by > kotlin.math.PI) by -= 2 * kotlin.math.PI
                while (by < -kotlin.math.PI) by += 2 * kotlin.math.PI
                d.last = a
                d.total += by
                turn(d.before, d.axis, snapTurn(d.total), d.about)
            }
        }
    }

    /** @return whether the boards may have changed */
    fun lift(x: Double, y: Double): Boolean {
        val d = doing ?: return false
        doing = null
        if (moved) return d !is Doing.Looking
        // A tap.
        if (d is Doing.Looking) { val b = under(x, y)?.first; if (b == null) { if (!several) picked = emptySet() } else toggle(b.id) }
        else if (d is Doing.Dragging) under(x, y)?.let { picked = setOf(it.first.id) }
        return false
    }

    /** A second finger came down: what the first one did is undone. */
    fun takeBack() {
        val d = doing ?: return
        doing = null
        val was = when (d) { is Doing.Looking -> { view?.let { camera = it }; return }; is Doing.Dragging -> d.before; is Doing.Pulling -> d.before; is Doing.Turning -> d.before }
        if (moved) { past = past.dropLast(1); put(was.boards, was.picked) }
    }

    private fun move(before: Was, by: V3, snapped: List<WoodAxis>) {
        val ids = picked
        var all = before.boards.map { if (it.id in ids) it.moved(by) else it }
        val one = if (snaps && snapped.isNotEmpty()) all.find { it.id in ids } else null
        if (one != null) { val to = snap(one, all, reach(one), snapped); all = all.map { if (it.id == one.id) it.moved(to) else it } }
        put(all)
    }

    /** 6 inches, as on the web, but no more than a finger's width: closer up, boards can be put more exactly. */
    private fun reach(b: Board) = min(SNAP, camera.inches(b.at) * 16)

    fun turn(degrees: Double, axis: WoodAxis) { if (picked.isNotEmpty()) { val was = now(); remember(was); turn(was, axis, radians(degrees), pivot()) } }

    private fun turn(before: Was, axis: WoodAxis, by: Double, about: V3) {
        val t = Turn.about(axis.way, by)
        put(before.boards.map { if (it.id in picked) it.copy(at = about + t.apply(it.at - about), angles = (t * it.turn).angles()) else it })
    }

    private fun snapTurn(radians: Double) = round(radians / FIFTEEN) * FIFTEEN

    // ── The arrows and rings ────────────────────────────────────────────────

    /** The middle of what's picked: the average of their middles. */
    fun pivot() = chosen.let { all -> all.fold(V3.ZERO) { s, b -> s + b.at } * (1.0 / all.size) }

    /** From the pivot to an arrow's tip, or a ring's edge, in inches: always as large on the screen. */
    fun handleSize() = camera.inches(pivot()) * HANDLE

    /** An arrow pointing nearly at the eye can't be pulled. */
    fun canPull(axis: WoodAxis) = camera.run { val p = pivot(); val a = see(p); val b = see(p + axis.way * handleSize()); a != null && b != null && hypot(b.first - a.first, b.second - a.second) > HANDLE * 0.2 }

    /** The half of a ring that faces the eye. */
    fun ring(axis: WoodAxis): List<V3> {
        val p = pivot()
        val r = handleSize()
        val (u, v) = when (axis) { WoodAxis.X -> WoodAxis.Y.way to WoodAxis.Z.way; WoodAxis.Y -> WoodAxis.Z.way to WoodAxis.X.way; WoodAxis.Z -> WoodAxis.X.way to WoodAxis.Y.way }
        val to = (camera.eye - p).unit()
        val front = atan2(to.dot(v), to.dot(u))
        // Seen from straight on, all of it.
        val sweep = if (abs(to.dot(axis.way)) > 0.95) kotlin.math.PI else kotlin.math.PI / 2
        return (0..32).map { i -> val a = front - sweep + sweep * i / 16; p + u * (r * kotlin.math.cos(a)) + v * (r * kotlin.math.sin(a)) }
    }

    private fun grabbed(x: Double, y: Double): Doing? {
        if (picked.isEmpty() || handles == Handles.NONE) return null
        val p = pivot()
        fun near(line: List<V3>): Double = line.map { camera.see(it) ?: return Double.MAX_VALUE }.zipWithNext { a, b -> away(x, y, a, b) }.min()
        if (handles == Handles.MOVE) {
            // From a little out, so the middle still drags the board.
            val axis = WoodAxis.entries.filter(::canPull).map { it to near(listOf(p + it.way * (handleSize() * 0.3), p + it.way * (handleSize() * 1.1))) }.minByOrNull { it.second }?.takeIf { it.second < FINGER }?.first ?: return null
            return Doing.Pulling(axis, now(), p, along(axis, p, x, y) ?: return null)
        }
        val axis = WoodAxis.entries.map { it to near(ring(it)) }.minBy { it.second }.takeIf { it.second < FINGER }?.first ?: return null
        val angle = turner(axis, p, x, y)
        val start = angle(x, y) ?: return null
        return Doing.Turning(axis, now(), p, angle, start, start)
    }

    /** How far along an axis through [p] a finger is: the point of the axis nearest its ray. */
    private fun along(axis: WoodAxis, p: V3, x: Double, y: Double): Double? {
        val ray = camera.ray(x, y)
        val b = axis.way.dot(ray.way)
        val d = 1 - b * b
        if (d < 1e-4) return null
        val w = p - ray.from
        return ((b * ray.way.dot(w) - axis.way.dot(w)) / d).takeIf { abs(it) < FARTHEST }
    }

    /** Which way round an axis a finger is. */
    private fun turner(axis: WoodAxis, p: V3, x: Double, y: Double): (Double, Double) -> Double? {
        val (u, v) = when (axis) { WoodAxis.X -> WoodAxis.Y.way to WoodAxis.Z.way; WoodAxis.Y -> WoodAxis.Z.way to WoodAxis.X.way; WoodAxis.Z -> WoodAxis.X.way to WoodAxis.Y.way }
        if (abs((camera.eye - p).unit().dot(axis.way)) > 0.25) return { a, b -> camera.ray(a, b).meets(p, axis.way)?.let { atan2((it - p).dot(v), (it - p).dot(u)) } }
        // A ring seen from its side is a line: along it is round it.
        val near = ring(axis).minBy { q -> camera.see(q)?.let { hypot(it.first - x, it.second - y) } ?: Double.MAX_VALUE }
        val way = axis.way.cross(near - p).unit()
        val a = camera.see(near)
        val b = camera.see(near + way * handleSize())
        if (a == null || b == null) return { _, _ -> null }
        val l = hypot(b.first - a.first, b.second - a.second).coerceAtLeast(1.0)
        return { q, r -> ((q - x) * (b.first - a.first) + (r - y) * (b.second - a.second)) / l / HANDLE }
    }

    companion object {
        const val SNAP = 6.0
        const val HANDLE = 84.0
        private const val FINGER = 24.0
        private const val SLOP = 6.0
        private const val ROOM = 110.0
        private const val QUARTER = 0.25
        private val FIFTEEN = radians(15.0)
        private const val HISTORY = 100
        const val MOST_COPIES = 200
        private const val FARTHEST = 4000.0

        private fun away(x: Double, y: Double, a: Pair<Double, Double>, b: Pair<Double, Double>): Double {
            val dx = b.first - a.first
            val dy = b.second - a.second
            val l = dx * dx + dy * dy
            val t = if (l == 0.0) 0.0 else (((x - a.first) * dx + (y - a.second) * dy) / l).coerceIn(0.0, 1.0)
            return hypot(x - a.first - t * dx, y - a.second - t * dy)
        }

        /** How far to move a board so its nearest sides meet or line up with another's (applyBoardSnap). */
        fun snap(b: Board, all: List<Board>, reach: Double = SNAP, axes: List<WoodAxis> = WoodAxis.entries): V3 {
            var by = V3.ZERO
            for (axis in axes) {
                var best: Double? = null
                for (o in all) if (o.id != b.id) {
                    val low = b.bounds.min[axis]
                    val high = b.bounds.max[axis]
                    for (d in listOf(o.bounds.min[axis] - low, o.bounds.max[axis] - low, o.bounds.min[axis] - high, o.bounds.max[axis] - high)) if (abs(d) <= reach && (best == null || abs(d) < abs(best))) best = d
                }
                best?.let { by = by.with(axis, it) }
            }
            return by
        }
    }
}
