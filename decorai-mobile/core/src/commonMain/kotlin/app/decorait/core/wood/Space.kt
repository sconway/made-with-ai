package app.decorait.core.wood

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/** Inches: x to the right, y up from the floor, z toward the front. */
internal data class V3(val x: Double, val y: Double, val z: Double) {
    operator fun plus(o: V3) = V3(x + o.x, y + o.y, z + o.z)
    operator fun minus(o: V3) = V3(x - o.x, y - o.y, z - o.z)
    operator fun times(k: Double) = V3(x * k, y * k, z * k)
    operator fun get(axis: WoodAxis) = when (axis) { WoodAxis.X -> x; WoodAxis.Y -> y; WoodAxis.Z -> z }
    fun with(axis: WoodAxis, v: Double) = when (axis) { WoodAxis.X -> copy(x = v); WoodAxis.Y -> copy(y = v); WoodAxis.Z -> copy(z = v) }
    fun dot(o: V3) = x * o.x + y * o.y + z * o.z
    fun cross(o: V3) = V3(y * o.z - z * o.y, z * o.x - x * o.z, x * o.y - y * o.x)
    val length get() = sqrt(dot(this))
    fun unit() = length.let { if (it == 0.0) this else this * (1 / it) }

    companion object { val ZERO = V3(0.0, 0.0, 0.0) }
}

enum class WoodAxis(internal val way: V3) { X(V3(1.0, 0.0, 0.0)), Y(V3(0.0, 1.0, 0.0)), Z(V3(0.0, 0.0, 1.0)) }

/** A turn, as three.js keeps them, so angles saved here and on the web mean the same. */
internal class Turn private constructor(private val x: Double, private val y: Double, private val z: Double, private val w: Double) {
    /** This turn, after [first]. */
    operator fun times(first: Turn) = Turn(
        x * first.w + w * first.x + y * first.z - z * first.y,
        y * first.w + w * first.y + z * first.x - x * first.z,
        z * first.w + w * first.z + x * first.y - y * first.x,
        w * first.w - x * first.x - y * first.y - z * first.z,
    )

    /** Where the three axes point after it. */
    val axes: List<V3> by lazy {
        listOf(
            V3(1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)),
            V3(2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)),
            V3(2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)),
        )
    }

    fun apply(v: V3) = axes[0] * v.x + axes[1] * v.y + axes[2] * v.z

    /** Angles about x, y and z, in radians (Euler order XYZ). */
    fun angles(): V3 {
        val (a, b, c) = axes
        val y = asin(c.x.coerceIn(-1.0, 1.0))
        return if (abs(c.x) < 0.9999999) V3(atan2(-c.y, c.z), y, atan2(-b.x, a.x)) else V3(atan2(b.z, b.y), y, 0.0)
    }

    companion object {
        fun of(angles: V3): Turn {
            val c1 = cos(angles.x / 2); val c2 = cos(angles.y / 2); val c3 = cos(angles.z / 2)
            val s1 = sin(angles.x / 2); val s2 = sin(angles.y / 2); val s3 = sin(angles.z / 2)
            return Turn(s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3)
        }

        fun about(axis: V3, radians: Double) = sin(radians / 2).let { Turn(axis.x * it, axis.y * it, axis.z * it, cos(radians / 2)) }
    }
}

internal fun radians(degrees: Double) = degrees * PI / 180
internal fun degrees(radians: Double) = radians * 180 / PI

/** The upright box around something. */
internal class Bounds(val min: V3, val max: V3) {
    val middle get() = (min + max) * 0.5
    fun and(o: Bounds) = Bounds(V3(minOf(min.x, o.min.x), minOf(min.y, o.min.y), minOf(min.z, o.min.z)), V3(maxOf(max.x, o.max.x), maxOf(max.y, o.max.y), maxOf(max.z, o.max.z)))
}
