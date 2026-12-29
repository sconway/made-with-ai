package app.decorait.core.wood

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/** A straight line out of the eye. [way] is one long. */
internal class Ray(val from: V3, val way: V3) {
    fun at(t: Double) = from + way * t

    /** Where it meets a flat surface ahead of the eye. */
    fun meets(point: V3, facing: V3): V3? {
        val d = way.dot(facing)
        if (abs(d) < 1e-6) return null
        val t = (point - from).dot(facing) / d
        return if (t > 0) at(t) else null
    }

    /** How far off it enters the board, or null. */
    fun meets(b: Board): Double? {
        val to = b.at - from
        val h = b.half
        var near = 0.0
        var far = Double.POSITIVE_INFINITY
        for ((axis, reach) in b.turn.axes.zip(listOf(h.x, h.y, h.z))) {
            val e = axis.dot(to)
            val f = axis.dot(way)
            if (abs(f) < 1e-9) { if (abs(e) > reach) return null; continue }
            val t1 = (e - reach) / f
            val t2 = (e + reach) / f
            near = max(near, min(t1, t2))
            far = min(far, max(t1, t2))
        }
        return if (near <= far) near else null
    }
}

/** Looks at [target] from a distance, like the web's OrbitControls. Screen sizes are in points. */
internal data class Camera(val target: V3 = V3.ZERO, val away: Double = USUAL, /** Round the room. */ val round: Double = atan2(60.0, 80.0), /** Down from straight above. */ val down: Double = kotlin.math.acos(60 / USUAL), val width: Double = 1.0, val height: Double = 1.0, /** Of half its angle from top to bottom. */ val lensTan: Double = TAN) {
    val eye by lazy { target + V3(sin(down) * sin(round), cos(down), sin(down) * cos(round)) * away }
    val ahead by lazy { (target - eye).unit() }
    val right by lazy { ahead.cross(WoodAxis.Y.way).unit() }
    val up by lazy { right.cross(ahead) }
    private val lens get() = height / 2 / lensTan

    fun ray(x: Double, y: Double) = Ray(eye, (ahead * lens + right * (x - width / 2) + up * (height / 2 - y)).unit())

    /** On the screen, or null behind the eye. */
    fun see(p: V3): Pair<Double, Double>? {
        val d = p - eye
        val z = d.dot(ahead)
        return if (z < 0.1) null else width / 2 + d.dot(right) / z * lens to height / 2 - d.dot(up) / z * lens
    }

    /** Inches to a point of the screen, that far off. */
    fun inches(at: V3) = max(0.1, (at - eye).dot(ahead)) / lens

    fun orbit(dx: Double, dy: Double) = copy(round = (round - 2 * PI * dx / height) % (2 * PI), down = (down - 2 * PI * dy / height).coerceIn(0.01, PI / 2 - 0.05))
    fun zoom(by: Double) = copy(away = (away / by).coerceIn(6.0, FARTHEST))
    fun pan(dx: Double, dy: Double) = (away / lens).let { k -> (target - right * (dx * k) + up * (dy * k)).let { copy(target = V3(it.x.coerceIn(-2000.0, 2000.0), it.y.coerceIn(0.0, 500.0), it.z.coerceIn(-2000.0, 2000.0))) } }

    /** The first view, or as far back as it takes to have [all] on the screen. */
    fun home(all: Bounds?): Camera {
        val first = Camera(width = width, height = height)
        if (all == null) return first
        val reach = (all.max - all.min).length / 2
        val narrow = TAN * min(1.0, width / height)
        val need = reach / (narrow / sqrt(1 + narrow * narrow)) * 1.05
        // Boards near the middle of the floor stay where the web shows them.
        val fits = first.away >= need + all.middle.length
        return if (fits) first else first.copy(target = all.middle, away = need.coerceIn(30.0, 3000.0))
    }

    /** What's closer than this isn't drawn. */
    val near get() = max(0.5, away / 400)

    /** For the graphics chip, column by column: x and y from -1 to 1, and depth from -1 to 1. */
    fun matrix(): FloatArray {
        val f = 1 / lensTan
        val a = f / (width / height)
        val far = 20000.0
        val c = (far + near) / (near - far)
        val d = 2 * far * near / (near - far)
        // Rows: right·p, up·p, -ahead·p
        val rx = -right.dot(eye); val uy = -up.dot(eye); val bz = ahead.dot(eye)
        return doubleArrayOf(
            a * right.x, f * up.x, -c * ahead.x, ahead.x,
            a * right.y, f * up.y, -c * ahead.y, ahead.y,
            a * right.z, f * up.z, -c * ahead.z, ahead.z,
            a * rx, f * uy, c * bz + d, -bz,
        ).map { it.toFloat() }.toFloatArray()
    }

    companion object {
        /** From [eye], looking [turn] clockwise from right and [tilt] up. */
        fun from(eye: V3, turn: Double, tilt: Double, width: Double, height: Double, lensTan: Double) =
            Camera(eye + V3(cos(turn) * cos(tilt), sin(tilt), sin(turn) * cos(tilt)), 1.0, atan2(-cos(turn), -sin(turn)), PI / 2 + tilt, width, height, lensTan)

        const val FARTHEST = 3000.0
        /** From (60, 60, 80) to the middle. */
        val USUAL = sqrt(60.0 * 60 + 60 * 60 + 80 * 80)
        val TAN = tan(45 * PI / 360)
    }
}
