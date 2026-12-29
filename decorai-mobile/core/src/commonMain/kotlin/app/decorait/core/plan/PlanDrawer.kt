package app.decorait.core.plan

import app.decorait.core.design.Tokens
import app.decorait.core.plan.read.Underlay
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** Turns a plan into shapes, as the web editor draws it (renderWall, renderOpening, buildFurnitureBody and so on). */
internal class PlanDrawer(private val plan: Plan, private val usualWall: Double, private val unit: PlanUnit, /** The pictures that are lines from an imported file. */ private val drawn: Map<String, Underlay.Kept> = lines(plan), /** The floor to draw faintly underneath. */ private val under: Plan? = null) {
    /** Where each traced picture is on this phone. */
    var files: Map<String, String> = emptyMap()

    private var known: List<Room>? = null
    private val spaces get() = known ?: plan.spaces().also { known = it }
    /** The rooms, worked out once until [changed]. */
    val rooms get() = spaces.filter { !it.solid }
    fun changed() { known = null }

    /** The plan itself. [picked] are drawn in the accent; [finished] is for a file, with the web's sizes for words. */
    fun plan(furniture: List<Item> = plan.furniture, picked: Set<String> = emptySet(), finished: Boolean = false, dimensions: Boolean = false): List<PlanShape> = Sketch().apply {
        under?.let { faint(it) }
        for (r in plan.pictures) {
            val kept = drawn[r.id]
            if (kept != null) shapes += Underlay.placed(kept, r.x, r.y, r.width, r.height, r.opacity) else shapes += PlanPicture(r.id, files[r.id], r.x, r.y, r.width, r.height, r.opacity)
        }
        // Over a drawing, a picture or another floor, the web's color, which what's beneath shows through.
        // A floor that's picked is pale enough to read the room's name on.
        rooms.forEachIndexed { i, r -> shape(r.points, fill = Finish.of(plan.roomFinishes[r.key]).floor?.let { 0x66000000L or FloorPattern.hex(it.color).toLong() } ?: if (plan.pictures.isEmpty() && under == null) tint((i * 47 + 200) % 360) else 0x0D6366F1) }
        val ink = if (finished) INK else Tokens.textSecondary
        for (s in spaces) if (s.solid) shape(s.points, fill = ink)
        for (w in plan.walls) {
            val color = if (w.id in picked) PICKED else ink
            val c = w.control
            // Flat where a door or window is, and otherwise a true curve.
            path(if (c == null || w.openings.isNotEmpty()) w.path().flatMapIndexed { i, p -> listOf(if (i == 0) 0.0 else 1.0, p.x, p.y) } else listOf(0.0, w.start.x, w.start.y, 2.0, c.x, c.y, w.end.x, w.end.y), stroke = color, width = w.thickness ?: usualWall, round = true)
        }
        for (w in plan.walls) for (o in w.openings) opening(w, o, o.id in picked)
        for (o in plan.free) free(o, o.id in picked)
        for (f in furniture.layered()) item(f)
        if (finished) {
            for (r in rooms) words(r, 24.0)
            for (l in plan.labels) text(l.text, l.x, l.y - 5, 14.0, MUTED)
            if (dimensions) for (w in plan.walls) dimension(w, 33.0, 24 + (w.thickness ?: usualWall) / 2, 0.0)
        }
    }.shapes

    /** Its walls, and its stairs: those come up, or go down, in the same place. */
    private fun Sketch.faint(floor: Plan) {
        for (w in floor.walls) path(w.path().flatMapIndexed { i, p -> listOf(if (i == 0) 0.0 else 1.0, p.x, p.y) }, stroke = FAINT, width = w.thickness ?: usualWall, round = true)
        for (f in floor.furniture) if (f.typeId == Plan.STAIRS) shape(f.cornersAround(), stroke = FAINT, width = 2.0, dash = listOf(8.0, 6.0))
    }

    /** Its name and area, no larger than fits. */
    private fun Sketch.words(r: Room, wanted: Double) {
        val name = plan.roomNames[r.key]
        val area = Measure.area(r.area, unit)
        val box = Box.around(r.points)!!
        val size = minOf(wanted, box.width * 0.9 / (max(name.orEmpty().length, area.length) * 0.6), box.height * 0.35)
        val apart = if (name == null) 0.0 else size * 0.625
        if (name != null) text(name, r.middle.x, r.middle.y - apart, size, Tokens.textSecondary, bold = true)
        text(area, r.middle.x, r.middle.y + apart, size, Tokens.textTertiary)
    }

    private fun Sketch.dimension(w: Wall, size: Double, off: Double, shortest: Double) {
        val length = distance(w.start, w.end)
        if (w.control != null || length < max(1.0, shortest)) return
        val x = (w.start.x + w.end.x) / 2
        val y = (w.start.y + w.end.y) / 2
        var px = -(w.end.y - w.start.y) / length
        var py = (w.end.x - w.start.x) / length
        // On the side away from the rest of the walls.
        val cx = plan.walls.sumOf { it.start.x + it.end.x } / (plan.walls.size * 2)
        val cy = plan.walls.sumOf { it.start.y + it.end.y } / (plan.walls.size * 2)
        if (distance(x + px * 10, y + py * 10, cx, cy) < distance(x - px * 10, y - py * 10, cx, cy)) { px = -px; py = -py }
        val words = Measure.length(length / SCALE, unit)
        // Beside an upright wall, its width has to clear it too.
        val clear = off + abs(px) * words.length * size * 0.22
        text(words, x + px * clear, y + py * off, size, if (shortest > 0) Tokens.textTertiary else MUTED, behind = if (shortest > 0) HALO else null)
    }

    private fun Sketch.opening(w: Wall, o: Opening, picked: Boolean) {
        val thick = w.thickness ?: usualWall
        val s = w.spot(o)
        val half = s.width / 2
        at(s.middle.x, s.middle.y, if (w.control == null) degrees(w.end.y - w.start.y, w.end.x - w.start.x) else degrees(s.dy, s.dx)) {
            when (o.type) {
                "door" -> {
                    // For a plain opening there's only the wall above it.
                    rect(-half, -thick / 2 - 1, s.width, thick + 2, WHITE, if (picked) PICKED else Tokens.textSecondary, if (picked) 3.0 else 2.0, if (o.kind == DoorKind.OPEN) OVERHEAD else emptyList())
                    door(o.kind, s.width, thick, o.swingRight, o.swingInvert, 2.0, w.clearOf(o, usualWall))
                }
                "garage" -> garage(half, thick, if (picked) PICKED else INK, if (picked) 3.0 else 1.0, MUTED, 0.6)
                else -> window(half, thick, picked)
            }
        }
    }

    private fun Sketch.free(o: FreeOpening, picked: Boolean) {
        val length = distance(o.start, o.end)
        at((o.start.x + o.end.x) / 2, (o.start.y + o.end.y) / 2, degrees(o.end.y - o.start.y, o.end.x - o.start.x)) {
            when (o.type) {
                "door" -> {
                    val edge = if (picked) PICKED else DOOR
                    if (o.kind == DoorKind.SWING || o.kind == DoorKind.DOUBLE) line(-length / 2, 0.0, length / 2, 0.0, edge, usualWall, round = true)
                    else rect(-length / 2, -usualWall / 2, length, usualWall, WHITE, edge, if (picked) 3.0 else 1.5, if (o.kind == DoorKind.OPEN) OVERHEAD else emptyList())
                    door(o.kind, length, usualWall, o.swingRight, o.swingInvert, 3.0, -length / 2 to length / 2)
                }
                "garage" -> garage(length / 2, usualWall, if (picked) PICKED else GARAGE, if (picked) 3.0 else 1.5, GARAGE, 0.8)
                else -> window(length / 2, usualWall, picked)
            }
        }
    }

    /** The door, open, and where it swings, folds or slides. [clear] is how far the wall goes either way. */
    private fun Sketch.door(kind: DoorKind, long: Double, thick: Double, right: Boolean, invert: Boolean, width: Double, clear: Pair<Double, Double>) {
        val shape = doorShape(kind, right, long, thick)
        fun within(x: Double) = max(clear.first, min(clear.second, x))
        shape.slot?.let { (from, to) ->
            val a = within(from)
            val b = within(to)
            if (b - a > 1) rect(a, -thick / 4, b - a, thick / 2, WHITE, Tokens.textSecondary, 1.0)
        }
        at(0.0, 0.0, sy = if (invert) -1.0 else 1.0) {
            if (shape.arc.isNotEmpty()) path(shape.arc, stroke = DOOR, width = 1.0, dash = listOf(4.0, 2.0))
            for ((a, b) in shape.lines) line(within(a.x), a.y, within(b.x), b.y, DOOR, width)
        }
    }

    private fun Sketch.garage(half: Double, thick: Double, edge: Long, width: Double, tick: Long, thin: Double) {
        rect(-half, -thick / 2, half * 2, thick, WHITE, edge, width)
        val panels = max(4, jsRound(half * 2 / SCALE).toInt())
        for (i in 1 until panels) (-half + i * half * 2 / panels).let { line(it, -thick / 2, it, thick / 2, tick, thin) }
    }

    private fun Sketch.window(half: Double, thick: Double, picked: Boolean) {
        rect(-half, -thick / 2, half * 2, thick, WINDOW, if (picked) PICKED else WINDOW_FRAME, if (picked) 3.0 else 2.0)
        line(0.0, -thick / 2, 0.0, thick / 2, WINDOW_FRAME, 2.0)
    }

    private fun Sketch.item(f: Item) = at(f.middle.x, f.middle.y, f.rotation) {
        at(-f.width / 2, -f.height / 2) {
            val drawn = PlanCatalog.drawings[f.typeId]
            when {
                f.typeId == Plan.STAIRS -> stairs(f)
                drawn == null -> rect(0.0, 0.0, f.width, f.height, stroke = INK)
                else -> {
                    val sx = f.width / drawn.width
                    val sy = f.height / drawn.height
                    at(-drawn.x * sx, -drawn.y * sy, sx = sx, sy = sy) { for (p in drawn.parts) path(p.steps, stroke = p.color, width = p.width * min(sx, sy), dash = p.dash.map { it * min(sx, sy) }) }
                }
            }
        }
    }

    private fun Sketch.stairs(f: Item) {
        val across = f.width >= f.height
        val long = max(f.width, f.height)
        val short = min(f.width, f.height)
        rect(0.0, 0.0, f.width, f.height, WHITE, INK)
        val treads = max(2, floor(long / (SCALE * 11 / 12)).toInt())
        val step = long / treads
        for (i in 1 until treads) if (across) line(i * step, 0.0, i * step, f.height, MUTED, 0.6) else line(0.0, i * step, f.width, i * step, MUTED, 0.6)
        val half = long * 0.3
        val head = min(short * 0.25, min(step * 0.6, 12.0))
        val size = max(6.0, min(short * 0.28, 14.0))
        // Drawn going right; upward when it's the taller way.
        at(f.width / 2, f.height / 2, if (across) 0.0 else -90.0) {
            path(listOf(0.0, -half, 0.0, 1.0, half, 0.0, 0.0, half - head, -head * 0.6, 1.0, half, 0.0, 1.0, half - head, head * 0.6), stroke = INK, round = true)
        }
        val says = if (f.direction == "down") "DN" else "UP"
        if (across) text(says, f.width / 2 - half - size * 0.9, f.height / 2, size, INK) else text(says, f.width / 2, f.height / 2 + half + size * 0.9, size, INK)
    }

    /** What's over the plan on the screen: words and measures big enough to read, the frame, and what's being drawn. */
    fun over(e: PlanEditor, dimensions: Boolean, /** The room last tapped. */ room: Room? = null, /** Whoever's walking through it, in feet. */ person: Person? = null, /** A finger can move and turn them. */ moves: Boolean = false): List<PlanShape> = Sketch().apply {
        val px = 1 / e.zoom
        if (room != null && e.picked.isEmpty()) shape(room.points, stroke = PICKED, width = 2 * px)
        for (r in rooms) {
            val box = Box.around(r.points)!!
            if (min(box.width, box.height) * e.zoom > 44) words(r, max(12 * px, min(14.0, 18 * px)))
        }
        for (l in plan.labels) text(l.text, l.x, l.y - 5, max(12 * px, min(14.0, 18 * px)), if (e.isPicked(l.id)) PICKED else Tokens.textSecondary, behind = HALO)
        if (dimensions) for (w in plan.walls) dimension(w, 11 * px, 14 * px + (w.thickness ?: usualWall) / 2, 40 * px)

        // As big at any zoom, and under what's there to drag.
        person?.let { p ->
            val x = p.at.x * SCALE
            val y = p.at.y * SCALE
            path(Sketch.arc(x, y, LOOK * px, p.turn - SIGHT, 2 * SIGHT) + listOf(1.0, x, y, 4.0), PICKED and 0x4DFFFFFF)
            circle(x, y, 8 * px, PICKED, WHITE, 2.5 * px)
            if (moves) circle(x + LOOK * px * cos(p.turn), y + LOOK * px * sin(p.turn), 4.5 * px, WHITE, PICKED, 1.5 * px)
        }

        val show = e.preview()
        if (e.tool == PlanTool.SELECT || e.tool == PlanTool.WALL) for (c in plan.corners) circle(c.x, c.y, 3.5 * px, WHITE, PICKED, 1.5 * px)
        for ((g, to) in show.guides) if (g.upright) line(g.corner.x, g.corner.y, g.corner.x, to.y, REFERENCE, px, listOf(6 * px, 4 * px)) else line(g.corner.x, g.corner.y, to.x, g.corner.y, REFERENCE, px, listOf(6 * px, 4 * px))

        for (f in plan.furniture) if (e.isPicked(f.id)) shape(f.cornersAround(), PICKED and 0x14FFFFFF, PICKED, px)
        if (e.picked.isNotEmpty()) e.frame()?.let { f ->
            shape(f.corners, PICKED and 0x08FFFFFF, PICKED, px, listOf(4 * px, 4 * px))
            f.knob?.let { line(f.stem, it, PICKED, 1.5 * px); circle(it.x, it.y, 9 * px, PICKED, WHITE, 2 * px); path(Sketch.arc(it.x, it.y, 4 * px, -PI, PI * 1.4), stroke = WHITE, width = 1.5 * px, round = true) }
            if (f.scales) for (c in f.corners) rect(c.x - 6 * px, c.y - 6 * px, 12 * px, 12 * px, WHITE, PICKED, 1.5 * px)
        }

        show.line?.let { (a, b) ->
            val color = when { !show.opening -> PICKED; e.tool == PlanTool.DOOR -> DOOR; e.tool == PlanTool.GARAGE -> GARAGE; else -> WINDOW_FRAME }
            line(a, b, if (show.opening) color else color and 0x99FFFFFF, usualWall, round = true)
            circle(a.x, a.y, 5 * px, color, WHITE, 1.5 * px)
            val length = distance(a, b)
            if (length > 1) {
                circle(b.x, b.y, 5 * px, color, WHITE, 1.5 * px)
                // Above the finger, where it can be seen.
                text(Measure.length(length / SCALE, unit), b.x, b.y - 44 * px, 16 * px, Tokens.textPrimary, bold = true, behind = WHITE)
            }
        }
        show.rectangle?.let { (a, b) ->
            val x = min(a.x, b.x)
            val y = min(a.y, b.y)
            val w = abs(a.x - b.x)
            val h = abs(a.y - b.y)
            rect(x, y, w, h, PICKED and 0x14FFFFFF, PICKED, 2 * px)
            if (w > 1 && h > 1) text("${Measure.length(w / SCALE, unit)} × ${Measure.length(h / SCALE, unit)}", x + w / 2, y - 16 * px, 16 * px, Tokens.textPrimary, bold = true, behind = WHITE)
        }
        show.marquee?.let { (a, b) -> rect(min(a.x, b.x), min(a.y, b.y), abs(a.x - b.x), abs(a.y - b.y), PICKED and 0x14FFFFFF, PICKED, px, listOf(4 * px, 3 * px)) }
        show.curve?.let { circle(it.x, it.y, 6 * px, REFERENCE, WHITE, 1.5 * px) }
        show.held?.let { circle(it.x, it.y, 11 * px, SNAP_OK and 0x40FFFFFF, SNAP_OK, 2 * px) }
        show.corner?.let { angles(it, px) }
    }.shapes

    /** The angles between the walls at a corner being dragged. */
    private fun Sketch.angles(c: Corner, px: Double) {
        val angles = c.walls.map { w -> (if (w.start === c) w.end else w.start).let { atan2(it.y - c.y, it.x - c.x) } }.sorted()
        if (angles.size < 2) return
        for (i in angles.indices) {
            val from = angles[i]
            val sweep = (angles[(i + 1) % angles.size] - from).let { if (it <= 0) it + 2 * PI else it }
            val whole = jsRound(sweep * 180 / PI).toInt()
            if (whole == 0 || whole == 360) continue
            val color = if (whole == 90) SNAP_OK else PICKED
            path(Sketch.arc(c.x, c.y, 30 * px, from, sweep), stroke = color, width = 1.5 * px)
            text("$whole°", c.x + 46 * px * cos(from + sweep / 2), c.y + 46 * px * sin(from + sweep / 2), 12 * px, color, bold = true, behind = WHITE)
        }
    }

    companion object {
        fun lines(plan: Plan) = plan.pictures.mapNotNull { p -> Underlay.read(p.dataUrl)?.let { p.id to it } }.toMap()

        const val WHITE = 0xFFFFFFFF
        const val INK = 0xFF333333
        /** The web's ink at 22%, but solid, so that it's no darker where two walls meet. */
        const val FAINT = 0xFFD2D2D2
        const val MUTED = 0xFF666666
        const val DOOR = 0xFF8B4513
        const val WINDOW = 0xFF87CEEB
        const val WINDOW_FRAME = 0xFF4A90A4
        const val GARAGE = 0xFF607D8B
        const val PICKED = 0xFF4F46E5
        const val SNAP_OK = 0xFF22C55E
        const val REFERENCE = 0xFF4A90E2
        private val OVERHEAD = listOf(6.0, 4.0)
        private const val HALO = 0xCCFFFFFF

        /** hsl(hue 55% 94%): a pale floor, another for each room. */
        /** Either side of where they look. */
        private const val SIGHT = 0.5
        /** How far the cone reaches, in the view's points. */
        const val LOOK = 36.0
        private fun tint(hue: Int): Long {
            val a = 0.55 * 0.06
            fun part(n: Int): Long { val k = (n + hue / 30.0) % 12; return jsRound(255 * (0.94 - a * max(-1.0, min(k - 3, min(9 - k, 1.0))))).toLong() }
            return 0xFF000000 or (part(0) shl 16) or (part(8) shl 8) or part(4)
        }

        /** Squares of what things snap to, of a foot or a metre, and of five; smaller ones close up. */
        fun grid(e: PlanEditor): List<PlanShape> {
            val from = e.toPlan(0.0, 0.0)
            val to = e.toPlan(e.viewWidth, e.viewHeight)
            fun lines(every: Double, /** Not those the next size up draws. */ except: Int?, color: Long): PlanPath? {
                if (every * e.zoom < 7) return null
                val steps = mutableListOf<Double>()
                fun each(a: Double, b: Double, line: (Double) -> Unit) { for (i in ceil(a / every).toLong()..floor(b / every).toLong()) if (except == null || i % except != 0L) line(i * every) }
                each(from.x, to.x) { steps += listOf(0.0, it, from.y, 1.0, it, to.y) }
                each(from.y, to.y) { steps += listOf(0.0, from.x, it, 1.0, to.x, it) }
                return if (steps.isEmpty()) null else PlanPath(steps.toDoubleArray(), null, color, 1 / e.zoom, emptyList(), false)
            }
            val step = Measure.gridStep(e.plan.unit)
            val one = Measure.toFeet(1.0, e.plan.unit) * SCALE
            return listOfNotNull(lines(step, jsRound(one / step).toInt(), 0xFFF0F0F0), lines(one, 5, 0xFFE6E6E6), lines(one * 5, null, 0xFFD0D0D0))
        }
    }
}
