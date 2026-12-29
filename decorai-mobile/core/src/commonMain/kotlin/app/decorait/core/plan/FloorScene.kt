package app.decorait.core.plan

import app.decorait.core.WoodView
import app.decorait.core.wood.BoardMesh
import app.decorait.core.wood.Camera
import app.decorait.core.wood.V3
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * A floor in 3D, or a whole house of them stacked, seen from above and turned with a finger: the web app's live view
 * (src/room3d/live.js). Walls between the eye and the rooms are cut down, so the inside always shows.
 * It's all in quarters of a foot around [origin], which suits the [Camera].
 * @param floors the lowest first
 * @param inside for walking through one: whole walls, ceilings, and the ground this far below; under zero it's a basement, with none to see
 */
internal class FloorScene(floors: List<Floor>, origin: Pt? = null, private val inside: Double? = null) {
    constructor(floor: Floor, origin: Pt? = null, inside: Double? = null) : this(listOf(floor), origin, inside)

    /** An outside wall: whole, what's left when it's cut, and which way is out. */
    private class Cut(val whole: Triangles, val low: Triangles, val at: V3, val out: V3)

    val empty = floors.all { it.walls.isEmpty() && it.rooms.isEmpty() && it.furniture.isEmpty() }
    /** The middle of it when it was first seen. */
    val origin: Pt
    private val stacked = floors.size > 1
    private val low: V3
    private val high: V3
    private val steady = Triangles()
    private val clear = Triangles()
    /** Floors with a picture, by which one. */
    private val covers = linkedMapOf<FloorFinish, Triangles>()
    /** Windows from inside: the sun comes in through them. */
    private val panes = Triangles()
    private val sunbeam: Sunbeam
    /** Around the house. */
    private val outdoors = Triangles()
    /** Someone walking looks from this far up. */
    val eyeLevel = min(EYE, floors[0].ceiling - 0.75)
    private val cuts = mutableListOf<Cut>()
    private var made: Pair<List<Boolean>, BoardMesh>? = null

    init {
        val all = floors.flatMap { f -> f.walls.flatMap { listOf(it.a, it.b) } + f.rooms.flatMap { it.points } + f.furniture.map { Pt(it.x, it.y) } }
        val from = Pt(all.minOfOrNull { it.x } ?: 0.0, all.minOfOrNull { it.y } ?: 0.0)
        val to = Pt(all.maxOfOrNull { it.x } ?: 0.0, all.maxOfOrNull { it.y } ?: 0.0)
        this.origin = origin ?: Pt((from.x + to.x) / 2, (from.y + to.y) / 2)
        sunbeam = Sunbeam(floors)
        // Each stands on the ones below.
        var up = 0.0
        var top = 0.0
        floors.forEachIndexed { i, f ->
            Story(f, up, i < floors.size - 1, if (i > 0) f.wells(floors[i - 1]) else null).build()
            if (f.walls.isNotEmpty() || f.rooms.isNotEmpty() || f.furniture.isNotEmpty()) top = up + if (f.walls.isEmpty()) 3.0 else f.ceiling
            up += f.storey
        }
        low = place(V(from.x - 0.25, from.y - 0.25, 0.0))
        high = place(V(to.x + 0.25, to.y + 0.25, top))
        if (inside != null && inside >= 0) {
            val color = DoubleArray(3) { shown(GRASS[it] * (1.7 + 2 * SUN.z * SUN_COLOR[it]) / PI) }
            val (a, b, c, d) = listOf(-1 to -1, 1 to -1, 1 to 1, -1 to 1).map { (x, z) -> V3(x * 1000 * FOOT, (-0.3 - inside) * FOOT, z * 1000 * FOOT) }
            for (p in listOf(a, b, c, a, c, d)) outdoors.add(p, color, color, p)
        }
    }

    private fun place(p: V) = V3((p.x - origin.x) * FOOT, p.z * FOOT, (p.y - origin.y) * FOOT)

    /** The sun's own view of it all, with just what's there in the picture. */
    private inner class Sunbeam(floors: List<Floor>) {
        private val across = SUN_WAY.cross(V3(0.0, 1.0, 0.0)).unit()
        private val up = across.cross(SUN_WAY)
        private val axes = listOf(across, up, SUN_WAY * -1.0)
        private val from: List<Double>
        private val size: List<Double>

        init {
            val all = floors.flatMap { f ->
                f.walls.flatMap { w -> listOf(w.a to w.thickness, w.b to w.thickness) } + f.rooms.flatMap { r -> r.points.map { it to 0.0 } } + f.furniture.map { Pt(it.x, it.y) to hypot(it.w, it.h) / 2 }
            }.ifEmpty { listOf(Pt(0.0, 0.0) to 0.0) }
            val top = floors.sumOf { it.storey }
            val corners = listOf(all.minOf { (p, r) -> p.x - r } - 1, all.maxOf { (p, r) -> p.x + r } + 1).flatMap { x ->
                listOf(all.minOf { (p, r) -> p.y - r } - 1, all.maxOf { (p, r) -> p.y + r } + 1).flatMap { y -> listOf(-1.5, top + 1).map { z -> place(V(x, y, z)) } }
            }
            from = axes.map { a -> corners.minOf { it.dot(a) } }
            size = axes.mapIndexed { i, a -> corners.maxOf { it.dot(a) } - from[i] }
        }

        /** Shadows are blurred over a few dots, so a slanted surface has to look that much nearer to the sun. */
        private val hair = SOFT * max(size[0], size[1]) / BoardMesh.Sun.SIDE

        fun see(p: V3) = axes.mapIndexed { i, a -> (p.dot(a) - from[i]) / size[i] }.let { (x, y, z) -> V3(x, y, z) }
        fun look(p: V3, facing: V3) = facing.dot(SUN_WAY).let { see(p + facing * (hair * sqrt(max(0.0, 1 - it * it))) + SUN_WAY * 0.02) }
        val matrix = (listOf(V3::x, V3::y, V3::z).flatMap { c -> axes.mapIndexed { i, a -> c(a) / size[i] } + 0.0 } + axes.indices.map { -from[it] / size[it] } + 1.0).map { it.toFloat() }.toFloatArray()
    }

    /**
     * One floor of it, [lift] feet up.
     * @param under another floor stands on this one: its stairs go all the way up
     * @param wells set when this one stands on another: a solid floor, open where these stairs come up
     */
    private inner class Story(floor: Floor, private val lift: Double, private val under: Boolean, private val wells: List<List<Pt>>?) : FloorBlocks(floor) {
        private var into = steady

        fun build() {
            val indoors = floor.rooms.map { it.points } + floor.solids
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
                val (here, there) = listOf(1, -1).map { s -> Pt(middle.x + out.x * step * s, middle.y + out.y * step * s).let { p -> indoors.any { inside(p, it) } } }
                if (here == there || inside != null) steady += whole
                else cuts += Cut(whole, rest, place(V(middle.x, middle.y, 0.0)), (if (here) -1.0 else 1.0).let { V3(out.x * it, 0.0, out.y * it) })
            }
            val base = if (wells == null) 0.0 else -BETWEEN
            for (points in floor.solids) {
                around(points, base, ceiling + TOP, WALL)
                ground(points, ceiling + TOP, CAP)
                if (wells != null) ground(points, base, WALL, down = true)
            }
            for (r in floor.rooms) {
                val holes = wells.orEmpty().filter { well -> well.all { inside(it, r.points) } }.fold(listOf<List<Pt>>()) { all, well -> if (all.any { o -> crosses(o, well) }) all else all.plusElement(well) }
                if (wells != null) {
                    around(r.points, -BETWEEN, -0.05, WALL)
                    holes.forEach { around(it, -BETWEEN, -0.05, WALL, inward = true) }
                    ground(r.points, -BETWEEN, WALL, holes, down = true)
                    ground(r.points, -0.05, WALL, holes)
                }
                r.finish.floor?.let { cover(r, it, holes) } ?: ground(r.points, 0.0, OTHER_FLOOR, holes)
                if (inside != null) {
                    ground(r.points, ceiling, CEILINGS, down = true)
                    // Never seen: a sheet alone lets the sun leak in along its edges, where shadows are blurred.
                    ground(r.points, ceiling + ROOF, CEILINGS)
                }
            }
            for (f in floor.furniture) {
                // The floor is open there already.
                if (f.down && wells.orEmpty().any { inside(Pt(f.x, f.y), it) }) continue
                for (s in Solids.of(f, ceiling, open = true, climb = if (under) floor.storey else null)) {
                    into = if (s.clear) clear else steady
                    solid(f, s)
                }
            }
            into = steady
        }

        private fun around(points: List<Pt>, from: Double, to: Double, paint: Paint, inward: Boolean = false) =
            sides(if ((Floor.area(points) < 0) != inward) points.reversed() else points, from, to, paint)

        private fun ground(points: List<Pt>, up: Double, paint: Paint, holes: List<List<Pt>> = emptyList(), down: Boolean = false) =
            RoomGuide.triangles(opened(points, holes)).forEach { (a, b, c) -> face(listOf(a, b, c).map { V(it.x, it.y, up) }, V(0.0, 0.0, if (down) -1.0 else 1.0), paint) }

        /** A floor in its own planks or tiles, which start from the plan's corner, as on the web. */
        private fun cover(r: Floor.Space, finish: FloorFinish, holes: List<List<Pt>>) {
            val into = covers.getOrPut(finish) { Triangles() }
            val pattern = FloorPattern.of(finish)
            val up = V(0.0, 0.0, 1.0)
            val light = light(up, true)
            val dark = light(up, false)
            for (t in RoomGuide.triangles(opened(r.points, holes))) for (p in t.toList())
                into.add(place(V(p.x, p.y, lift)), light, dark, sunbeam.look(place(V(p.x, p.y, lift)), V3(0.0, 1.0, 0.0)), (if (r.long) p.y else p.x) / pattern.wide, (if (r.long) p.x else -p.y) / pattern.deep)
        }

        /** What falls on something [facing] that way, by color, in the sun or out of it. */
        private fun light(facing: V, sunny: Boolean): DoubleArray {
            val up = 0.5 * facing.z + 0.5
            val sun = if (sunny) max(0.0, facing.dot(SUN)) * 2 else 0.0
            // Under a ceiling the sky does little: light from all around, and a little from one side so walls differ.
            val lamp = if (inside != null) 1.3 + 0.7 * max(0.0, facing.dot(SIDE)) else 0.0
            return DoubleArray(3) { ((GROUND[it] + (1 - GROUND[it]) * up) * 1.7 + lamp + sun * SUN_COLOR[it]) / PI }
        }

        override fun face(shape: List<V>, facing: V, paint: Paint) {
            val (color, dark) = listOf(true, false).map { sunny -> light(facing, sunny).let { light -> DoubleArray(3) { shown(paint.color[it] * light[it] + (paint.glow?.get(it) ?: 0.0)) } } }
            val into = if (paint === GLASS && inside != null) panes else into
            val way = V3(facing.x, facing.z, facing.y)
            val at = shape.map { place(V(it.x, it.y, it.z + lift)) }
            for (i in 1 until at.size - 1) for (p in listOf(at[0], at[i], at[i + 1])) into.add(p, color, dark, sunbeam.look(p, way))
        }
    }

    /** What's drawn as [camera] sees it: the same object until a wall goes down or comes back up. */
    private fun mesh(camera: Camera): BoardMesh {
        val hidden = cuts.map { (camera.eye - it.at).dot(it.out) > 0 }
        made?.let { if (it.first == hidden) return it.second }
        val parts = listOf(outdoors, panes, steady) + cuts.mapIndexed { i, c -> if (hidden[i]) c.low else c.whole } + covers.values + clear
        val all = FloatArray(parts.sumOf { it.size })
        var at = 0
        val shades = FloatArray(all.size / BoardMesh.STRIDE * BoardMesh.Sun.STRIDE)
        for (p in parts) {
            p.numbers.copyInto(all, at, 0, p.size)
            p.shades.copyInto(shades, at / BoardMesh.STRIDE * BoardMesh.Sun.STRIDE, 0, p.size / BoardMesh.STRIDE * BoardMesh.Sun.STRIDE)
            at += p.size
        }
        val solid = (all.size - clear.size - covers.values.sumOf { it.size }) / BoardMesh.STRIDE
        var from = solid
        val worn = covers.map { (finish, t) -> BoardMesh.Cover(finish, from, t.size / BoardMesh.STRIDE).also { from += it.count } }
        return BoardMesh(all, solid, worn, BoardMesh.Sun(shades, sunbeam.matrix, (outdoors.size + panes.size) / BoardMesh.STRIDE)).also { made = hidden to it }
    }

    fun seen(camera: Camera) = WoodView(mesh(camera), camera.matrix(), camera.width, camera.height, ground = false)

    /** As someone in it sees it: a natural lens at eye level, and wide enough in a narrow view. */
    fun from(p: Person, width: Double, height: Double): Camera {
        val w = max(1.0, width)
        val h = max(1.0, height)
        val lens = (tan(35 * PI / 180) / (w / h)).coerceIn(tan(55 * PI / 360), tan(80 * PI / 360))
        return Camera.from(place(V(p.at.x, p.at.y, 0.0)).copy(y = eyeLevel * FOOT), p.turn, p.tilt, w, h, lens)
    }

    /** What's at a point of the picture, on the plan and up from the floor. The ground outside is nothing. */
    fun hit(camera: Camera, x: Double, y: Double): V? {
        val ray = camera.ray(x, y)
        val mesh = mesh(camera)
        // Someone in a doorway can be standing in the door.
        val from = camera.near / ray.way.dot(camera.ahead)
        fun corner(i: Int) = (i * BoardMesh.STRIDE).let { V3(mesh.corners[it].toDouble(), mesh.corners[it + 1].toDouble(), mesh.corners[it + 2].toDouble()) }
        var near = Double.POSITIVE_INFINITY
        for (i in outdoors.size / BoardMesh.STRIDE until mesh.count step 3) {
            val a = corner(i)
            val u = corner(i + 1) - a
            val v = corner(i + 2) - a
            val n = ray.way.cross(v)
            val d = u.dot(n)
            if (abs(d) < 1e-12) continue
            val to = ray.from - a
            val s = to.dot(n) / d
            val m = to.cross(u)
            val t = ray.way.dot(m) / d
            val far = v.dot(m) / d
            if (s >= 0 && t >= 0 && s + t <= 1 && far > from && far < near) near = far
        }
        return if (near.isInfinite()) null else ray.at(near).let { V(it.x / FOOT + origin.x, it.z / FOOT + origin.y, it.y / FOOT) }
    }

    /** Far enough back that every corner of it is inside the picture. From the front, a little to the right, or [from] where it's seen now. */
    fun fit(width: Double, height: Double, from: Camera? = null): Camera {
        val middle = (low + high) * 0.5
        val c = Camera(V3(middle.x, if (stacked) middle.y else min(2 * FOOT, middle.y), middle.z), 1.0, from?.round ?: if (stacked) STACKED_ROUND else START_ROUND, from?.down ?: if (stacked) STACKED_DOWN else START_DOWN, max(1.0, width), max(1.0, height))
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
        /** The same corners, for [BoardMesh.Sun]. */
        var shades = FloatArray(0)
        var size = 0
        private val shaded get() = size / BoardMesh.STRIDE * BoardMesh.Sun.STRIDE
        private fun room(more: Int) {
            if (size + more <= numbers.size) return
            numbers = numbers.copyOf(max(size + more, numbers.size * 2))
            shades = shades.copyOf(numbers.size / BoardMesh.STRIDE * BoardMesh.Sun.STRIDE)
        }

        /** Without a picture it's always as far from its edges, so none are drawn. */
        fun add(p: V3, color: DoubleArray, dark: DoubleArray, look: V3, across: Double = 1.0, down: Double = 1.0) {
            room(BoardMesh.STRIDE)
            var i = shaded
            for (n in doubleArrayOf(dark[0], dark[1], dark[2], look.x, look.y, look.z)) shades[i++] = n.toFloat()
            for (n in doubleArrayOf(p.x, p.y, p.z, color[0], color[1], color[2])) numbers[size++] = n.toFloat()
            numbers[size++] = across.toFloat(); numbers[size++] = down.toFloat(); numbers[size++] = 2f; numbers[size++] = 2f
        }

        operator fun plusAssign(o: Triangles) { room(o.size); o.numbers.copyInto(numbers, size, 0, o.size); o.shades.copyInto(shades, shaded, 0, o.shaded); size += o.size }
    }

    companion object {
        /** In the camera's units. */
        const val FOOT = 4.0
        private val START_ROUND = atan2(0.45, 0.9)
        private val START_DOWN = acos(1.05 / sqrt(0.45 * 0.45 + 1.05 * 1.05 + 0.9 * 0.9))
        /** Across, down the plan and up. */
        private val SUN = V(-0.55, 0.5, 1.5).unit()
        /** The same in the camera's directions. */
        private val SUN_WAY = V3(SUN.x, SUN.z, SUN.y)
        /** As many dots as a shadow's edge is blurred to either side, and one more. */
        private const val SOFT = 6.0
        private val SUN_COLOR = FloorBlocks.linear(0xFFF1DC)
        private val GROUND = FloorBlocks.linear(0xCFC6B8)
        private val GRASS = FloorBlocks.linear(0xC9CFC0)
        private val SIDE = V(-0.5, 1.0, 0.6).unit()
        private const val EYE = 5.25
        private const val ROOF = 0.5
        /** From the front too, but lower, to see in under each floor. */
        private val STACKED_ROUND = atan2(0.5, 0.9)
        private val STACKED_DOWN = acos(0.5 / sqrt(0.5 * 0.5 + 0.5 * 0.5 + 0.9 * 0.9))

        /** What's between one floor's ceiling and the next floor. */
        const val BETWEEN = 1.0
        /** From a floor to the one on it. */
        val Floor.storey get() = ceiling + BETWEEN

        /** Where stairs come up from the floor [below]: a hair inside their outline, so they clear the walls. */
        fun Floor.wells(below: Floor): List<List<Pt>> = below.furniture.filter { it.type == Plan.STAIRS && !it.down }.map { f ->
            val w = max(0.1, f.w / 2 - 0.05)
            val h = max(0.1, f.h / 2 - 0.05)
            listOf(-w to -h, w to -h, w to h, -w to h).map { (x, y) -> rotated(Pt(f.x + x, f.y + y), Pt(f.x, f.y), f.rotation) }
        }

        private fun turn(a: Pt, b: Pt, c: Pt) = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
        private fun meet(a: Pt, b: Pt, c: Pt, d: Pt) = turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0
        private fun List<Pt>.edges() = indices.map { this[it] to this[(it + 1) % size] }
        private fun crosses(a: List<Pt>, b: List<Pt>) = a.any { inside(it, b) } || b.any { inside(it, a) } || a.edges().any { (p, q) -> b.edges().any { (r, s) -> meet(p, q, r, s) } }

        /** A shape with [holes] in it as one line: in along a cut to each hole, around it, and back out. */
        fun opened(shape: List<Pt>, holes: List<List<Pt>>): List<Pt> {
            var line = if (Floor.area(shape) < 0) shape.reversed() else shape
            for ((n, h) in holes.withIndex()) {
                val hole = if (Floor.area(h) > 0) h.reversed() else h
                val edges = line.edges() + holes.drop(n).flatMap { it.edges() }
                // The shortest cut that crosses nothing and touches no other corner.
                val corners = line + holes.drop(n).flatten()
                val (i, j) = line.indices.flatMap { i -> hole.indices.map { i to it } }.sortedBy { (i, j) -> distance(line[i], hole[j]) }.firstOrNull { (i, j) ->
                    val p = line[i]
                    val q = hole[j]
                    val long = distance(p, q)
                    edges.none { (a, b) -> meet(p, q, a, b) } && corners.none { c -> c != p && c != q && abs(turn(p, q, c)) < 1e-6 * long && distance(p, c) < long && distance(q, c) < long }
                } ?: continue
                line = line.take(i + 1) + hole.drop(j) + hole.take(j + 1) + line.drop(i)
            }
            return line
        }
        private fun shown(light: Double) = light.coerceIn(0.0, 1.0).let { if (it <= 0.0031308) it * 12.92 else 1.055 * it.pow(1 / 2.4) - 0.055 }
    }
}
