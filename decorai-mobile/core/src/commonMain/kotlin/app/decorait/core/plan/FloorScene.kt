package app.decorait.core.plan

import app.decorait.core.WoodView
import app.decorait.core.wood.BoardMesh
import app.decorait.core.wood.Camera
import app.decorait.core.wood.V3
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sqrt

/**
 * A whole floor in 3D, seen from above and turned with a finger: the web app's live view (src/room3d/live.js).
 * Walls between the eye and the rooms are cut down, so the inside always shows.
 * It's all in quarters of a foot around [origin], which suits the [Camera].
 */
internal class FloorScene(floor: Floor, origin: Pt? = null) : FloorBlocks(floor) {
    /** An outside wall: whole, what's left when it's cut, and which way is out. */
    private class Cut(val whole: Triangles, val low: Triangles, val at: V3, val out: V3)

    val empty = floor.walls.isEmpty() && floor.rooms.isEmpty() && floor.furniture.isEmpty()
    /** The middle of the floor when it was first seen. */
    val origin: Pt
    private val low: V3
    private val high: V3
    private val steady = Triangles()
    private val clear = Triangles()
    private val cuts = mutableListOf<Cut>()
    private var into = steady
    private var made: Pair<List<Boolean>, BoardMesh>? = null

    init {
        val all = floor.walls.flatMap { listOf(it.a, it.b) } + floor.rooms.flatMap { it.points } + floor.furniture.map { Pt(it.x, it.y) }
        val from = Pt(all.minOfOrNull { it.x } ?: 0.0, all.minOfOrNull { it.y } ?: 0.0)
        val to = Pt(all.maxOfOrNull { it.x } ?: 0.0, all.maxOfOrNull { it.y } ?: 0.0)
        this.origin = origin ?: Pt((from.x + to.x) / 2, (from.y + to.y) / 2)
        low = place(V(from.x - 0.25, from.y - 0.25, 0.0))
        high = place(V(to.x + 0.25, to.y + 0.25, if (floor.walls.isEmpty()) 3.0 else ceiling))
        build()
    }

    private fun place(p: V) = V3((p.x - origin.x) * FOOT, p.z * FOOT, (p.y - origin.y) * FOOT)

    private fun build() {
        val inside = floor.rooms.map { it.points } + floor.solids
        for (w in floor.walls) {
            val whole = Triangles()
            val rest = Triangles()
            into = whole
            wall(w) { draw -> into = rest; draw(); into = whole }
            into = steady
            val length = distance(w.a, w.b)
            if (length < 0.05) continue
            // One with a room on one side only is an outside wall.
            val out = Pt(-(w.b.y - w.a.y) / length, (w.b.x - w.a.x) / length)
            val middle = Pt((w.a.x + w.b.x) / 2, (w.a.y + w.b.y) / 2)
            val step = w.thickness / 2 + 0.2
            val (here, there) = listOf(1, -1).map { s -> Pt(middle.x + out.x * step * s, middle.y + out.y * step * s).let { p -> inside.any { inside(p, it) } } }
            if (here == there) steady += whole
            else cuts += Cut(whole, rest, place(V(middle.x, middle.y, 0.0)), (if (here) -1.0 else 1.0).let { V3(out.x * it, 0.0, out.y * it) })
        }
        for (points in floor.solids) {
            sides(if (Floor.area(points) < 0) points.reversed() else points, 0.0, ceiling + TOP, WALL)
            ground(points, ceiling + TOP, CAP)
        }
        for (r in floor.rooms) ground(r.points, 0.0, r.finish.floor?.let { Paint(FloorPattern.hex(it.color)) } ?: OTHER_FLOOR)
        for (f in floor.furniture) for (s in Solids.of(f, ceiling, open = true)) {
            into = if (s.clear) clear else steady
            solid(f, s)
        }
        into = steady
    }

    private fun ground(points: List<Pt>, up: Double, paint: Paint) = RoomGuide.triangles(points).forEach { (a, b, c) -> face(listOf(a, b, c).map { V(it.x, it.y, up) }, V(0.0, 0.0, 1.0), paint) }

    override fun face(shape: List<V>, facing: V, paint: Paint) {
        val up = 0.5 * facing.z + 0.5
        val sun = max(0.0, facing.dot(SUN)) * 2
        val color = DoubleArray(3) { shown(paint.color[it] * ((GROUND[it] + (1 - GROUND[it]) * up) * 1.7 + sun * SUN_COLOR[it]) / PI + (paint.glow?.get(it) ?: 0.0)) }
        val at = shape.map(::place)
        for (i in 1 until at.size - 1) for (p in listOf(at[0], at[i], at[i + 1])) into.add(p, color)
    }

    /** What's drawn as [camera] sees it: the same object until a wall goes down or comes back up. */
    private fun mesh(camera: Camera): BoardMesh {
        val hidden = cuts.map { (camera.eye - it.at).dot(it.out) > 0 }
        made?.let { if (it.first == hidden) return it.second }
        val parts = listOf(steady) + cuts.mapIndexed { i, c -> if (hidden[i]) c.low else c.whole } + clear
        val all = FloatArray(parts.sumOf { it.size })
        var at = 0
        for (p in parts) { p.numbers.copyInto(all, at, 0, p.size); at += p.size }
        return BoardMesh(all, (all.size - clear.size) / BoardMesh.STRIDE).also { made = hidden to it }
    }

    fun seen(camera: Camera) = WoodView(mesh(camera), camera.matrix(), camera.width, camera.height, ground = false)

    /** Far enough back that every corner of it is inside the picture. From the front, a little to the right, or [from] where it's seen now. */
    fun fit(width: Double, height: Double, from: Camera? = null): Camera {
        val middle = (low + high) * 0.5
        val c = Camera(V3(middle.x, min(2 * FOOT, middle.y), middle.z), 1.0, from?.round ?: START_ROUND, from?.down ?: START_DOWN, max(1.0, width), max(1.0, height))
        val tall = Camera.TAN * 0.92
        val wide = tall * c.width / c.height
        var away = 4 * FOOT
        for (x in listOf(low.x, high.x)) for (y in listOf(low.y, high.y)) for (z in listOf(low.z, high.z)) {
            val d = V3(x, y, z) - c.target
            away = max(away, -d.dot(c.ahead) + max(abs(d.dot(c.right)) / wide, abs(d.dot(c.up)) / tall))
        }
        return c.copy(away = min(away, Camera.FARTHEST))
    }

    /** Numbers for the graphics chip, as many as it takes. */
    private class Triangles {
        var numbers = FloatArray(0)
        var size = 0
        private fun room(more: Int) { if (size + more > numbers.size) numbers = numbers.copyOf(max(size + more, numbers.size * 2)) }

        fun add(p: V3, color: DoubleArray) {
            room(BoardMesh.STRIDE)
            for (n in doubleArrayOf(p.x, p.y, p.z, color[0], color[1], color[2])) numbers[size++] = n.toFloat()
            // Always as far from its edges, so none are drawn.
            numbers[size++] = 1f; numbers[size++] = 1f; numbers[size++] = 2f; numbers[size++] = 2f
        }

        operator fun plusAssign(o: Triangles) { room(o.size); o.numbers.copyInto(numbers, size, 0, o.size); size += o.size }
    }

    companion object {
        /** In the camera's units. */
        const val FOOT = 4.0
        private val START_ROUND = atan2(0.45, 0.9)
        private val START_DOWN = acos(1.05 / sqrt(0.45 * 0.45 + 1.05 * 1.05 + 0.9 * 0.9))
        /** Across, down the plan and up. */
        private val SUN = V(-0.55, 0.5, 1.5).unit()
        private val SUN_COLOR = linear(0xFFF1DC)
        private val GROUND = linear(0xCFC6B8)
        private fun shown(light: Double) = light.coerceIn(0.0, 1.0).let { if (it <= 0.0031308) it * 12.92 else 1.055 * it.pow(1 / 2.4) - 0.055 }
    }
}
