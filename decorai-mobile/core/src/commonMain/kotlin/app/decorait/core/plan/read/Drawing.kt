package app.decorait.core.plan.read

import app.decorait.core.plan.At
import app.decorait.core.plan.Pt
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

// What a DXF or PDF file has in it, with y going down. Reading a file is the web's src/planImport, in the same order,
// so both find the same rooms in it.

/** A straight line. */
internal class Stroke(
    val x1: Double, val y1: Double, val x2: Double, val y2: Double,
    val layer: String? = null, val width: Double = 0.0, /** An edge of a filled shape. */ val filled: Boolean = false, val color: String? = null,
    val block: String? = null, val blockSize: Double? = null, /** A piece of a curve. */ val bent: Boolean = false,
) {
    /** Fills a wall, with many like it. */
    var hatch = false
    val length get() = hypot(x2 - x1, y2 - y1)
}

/** From s to e by way of m. */
internal class Arc(
    val cx: Double, val cy: Double, val r: Double, val sx: Double, val sy: Double, val ex: Double, val ey: Double, val mx: Double, val my: Double,
    val layer: String? = null, val block: String? = null, val circle: Boolean = false, val color: String? = null, val width: Double = 0.0,
)

internal class Curve(val x0: Double, val y0: Double, val x1: Double, val y1: Double, val x2: Double, val y2: Double, val x3: Double, val y3: Double, val color: String? = null, val width: Double = 0.0)

/** Words, by their middle. */
internal class Lettering(val x: Double, val y: Double, val text: String, val height: Double, val layer: String? = null, val rotation: Double = 0.0)

/** A block put on a DXF drawing: a bed, a door. */
internal class Placement(val name: String, val layer: String?, val cx: Double, val cy: Double, val w: Double, val h: Double, val rotation: Double)

internal class Drawing(
    val strokes: List<Stroke>, val arcs: List<Arc>, val curves: List<Curve>, val texts: List<Lettering>, val placements: List<Placement>,
    /** As the file says. */ val feetPerUnit: Double?, val pdf: Boolean, val page: Int = 1, val pages: Int = 1,
)

/** Why a file can't be read, in words for them. */
internal class UnreadablePlan(override val message: String) : Exception(message)

/** Some of a drawing's parts, by their places in its lists. */
internal open class Parts(val strokes: List<Int>, val arcs: List<Int> = emptyList(), val curves: List<Int> = emptyList()) { val count get() = strokes.size + arcs.size + curves.size }

/** What a line is taken for. */
internal enum class Role { NONE, OTHER, WALL, DOOR, WINDOW, FURNITURE, STAIRS, ROOM, IGNORE, /** An open door. */ LEAF }

internal class Bounds(val minX: Double, val minY: Double, val maxX: Double, val maxY: Double) {
    val width get() = maxX - minX
    val height get() = maxY - minY
    val longest get() = max(width, height)
    val area get() = width * height
    fun contains(x: Double, y: Double) = x in minX..maxX && y in minY..maxY
    fun meets(b: Bounds) = b.maxX >= minX && b.minX <= maxX && b.maxY >= minY && b.minY <= maxY
}

internal class Around {
    var minX = Double.POSITIVE_INFINITY; var minY = Double.POSITIVE_INFINITY
    var maxX = Double.NEGATIVE_INFINITY; var maxY = Double.NEGATIVE_INFINITY
    val empty get() = minX.isInfinite()
    fun add(x: Double, y: Double) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y }
    fun add(p: At) = add(p.x, p.y)
    fun box() = if (empty) null else Bounds(minX, minY, maxX, maxY)
}

internal operator fun At.minus(o: At) = Pt(x - o.x, y - o.y)
internal operator fun At.plus(o: At) = Pt(x + o.x, y + o.y)
internal operator fun At.times(k: Double) = Pt(x * k, y * k)
internal infix fun At.dot(o: At) = x * o.x + y * o.y
internal val At.length get() = hypot(x, y)

internal const val DEG = PI / 180

/** Between two lines' angles, whichever way they were drawn. */
internal fun between(a: Double, b: Double): Double { val d = abs(a - b) % PI; return min(d, PI - d) }

/** A line's own axes: [u] along it and [n] across. [a] and [b] are where it starts and ends along u; [off] is how far out it is along n. */
internal open class Frame(val p1: Pt, val p2: Pt) {
    val length = hypot(p2.x - p1.x, p2.y - p1.y)
    val theta = atan2(p2.y - p1.y, p2.x - p1.x).let { if (it < 0) it + PI else it }.let { if (it >= PI) it - PI else it }
    val u = Pt(cos(theta), sin(theta))
    val n = Pt(-u.y, u.x)
    val off = n dot p1
    val a = min(u dot p1, u dot p2)
    val b = max(u dot p1, u dot p2)
}

internal fun toSegment(px: Double, py: Double, x1: Double, y1: Double, x2: Double, y2: Double): Double {
    val dx = x2 - x1
    val dy = y2 - y1
    val square = dx * dx + dy * dy
    val t = if (square != 0.0) (((px - x1) * dx + (py - y1) * dy) / square).coerceIn(0.0, 1.0) else 0.0
    return hypot(px - (x1 + dx * t), py - (y1 + dy * t))
}
internal fun toSegment(p: At, a: At, b: At) = toSegment(p.x, p.y, a.x, a.y, b.x, b.y)

/** x' = a·x + c·y + e, y' = b·x + d·y + f */
internal class Matrix(val a: Double, val b: Double, val c: Double, val d: Double, val e: Double, val f: Double) {
    operator fun times(n: Matrix) = Matrix(a * n.a + c * n.b, b * n.a + d * n.b, a * n.c + c * n.d, b * n.c + d * n.d, a * n.e + c * n.f + e, b * n.e + d * n.f + f)
    operator fun invoke(x: Double, y: Double) = Pt(a * x + c * y + e, b * x + d * y + f)
    operator fun invoke(p: At) = invoke(p.x, p.y)
    val scale get() = sqrt(abs(a * d - b * c))
    companion object { val SAME = Matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0) }
}

/** Joins things that belong together. */
internal class Joined(n: Int) {
    private val to = IntArray(n) { it }
    fun find(at: Int): Int { var i = at; while (to[i] != i) { to[i] = to[to[i]]; i = to[i] }; return i }
    fun join(a: Int, b: Int) { val x = find(a); val y = find(b); if (x != y) to[x] = y }
}

/** Two whole numbers as one key. */
internal fun cell(x: Int, y: Int) = (x.toLong() shl 32) xor (y.toLong() and 0xFFFFFFFFL)

internal fun List<Double>.median(): Double { val s = sorted(); val m = s.size / 2; return if (s.size % 2 == 1) s[m] else (s[m - 1] + s[m]) / 2 }
