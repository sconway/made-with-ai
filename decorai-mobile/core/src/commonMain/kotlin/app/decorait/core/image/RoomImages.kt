package app.decorait.core.image

import app.decorait.core.design.PixelSize
import app.decorait.core.plan.PlanDrawing
import kotlinx.coroutines.CancellationException
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/** [rgba]: four bytes a pixel, row by row. */
class Pixels(val width: Int, val height: Int, val rgba: ByteArray)

/** Big pictures on a phone with little memory: null rather than a crash. */
internal inline fun <T> heavy(work: () -> T): T? = try { work() } catch (e: CancellationException) { throw e } catch (_: Exception) { null } catch (_: Error) { null }

/** The part of a picture to keep, and the size to draw it at. */
data class ShapePlan(val x: Int, val y: Int, val cropWidth: Int, val cropHeight: Int, val width: Int, val height: Int)

/** Picture work the phone does itself. Everything answers null for a picture it can't open. */
interface ImageTools {
    /** Upright, at most [maxEdge] on its long side, as a JPEG with nothing else in it (no location). */
    fun toRoomPhoto(bytes: ByteArray, maxEdge: Int): ByteArray?
    fun size(bytes: ByteArray): PixelSize?
    /** Scaled to [width] across. */
    fun pixels(bytes: ByteArray, width: Int): Pixels?
    /** Stretched to exactly this size. */
    fun pixels(bytes: ByteArray, size: PixelSize): Pixels?
    /** @param quality 1 to 100 */
    fun jpeg(pixels: Pixels, quality: Int): ByteArray?
    /** Exact, for a mask. */
    fun png(pixels: Pixels): ByteArray?
    fun reshape(bytes: ByteArray, plan: ShapePlan): ByteArray?
    /** [plan] drawn as a JPEG. */
    fun card(pictures: List<ByteArray>, plan: CardPlan): ByteArray?
    /**
     * Part of a floor plan, drawn on white: a PNG, or a JPEG when there's a [quality].
     * @param pictures the files of its traced pictures, by id
     */
    fun plan(drawing: PlanDrawing, width: Int, height: Int, pictures: Map<String, ByteArray>, quality: Int? = null): ByteArray?
    /** How wide some words come out on a card. */
    fun widthOf(text: String, size: Double, weight: Int, serif: Boolean): Double
}

/** Is there furniture in the photo? The web app's detectEmptyRoom: how busy it is, the middle counting most. */
object EmptyRoom {
    const val SAMPLE_WIDTH = 200
    private const val EDGE = 45f
    private const val EMPTY_BELOW = 0.39

    fun isEmpty(sample: Pixels) = edgeRatio(sample) < EMPTY_BELOW

    fun edgeRatio(sample: Pixels): Double {
        val w = sample.width
        val h = sample.height
        val gray = FloatArray(w * h) { p ->
            fun c(o: Int) = sample.rgba[p * 4 + o].toInt() and 255
            (0.299 * c(0) + 0.587 * c(1) + 0.114 * c(2)).toFloat()
        }
        val cx = (w - 1) / 2.0
        val cy = (h - 1) / 2.0
        val far = hypot(cx, cy)
        var edges = 0.0
        var total = 0.0
        for (y in 1 until h - 1) for (x in 1 until w - 1) {
            val i = y * w + x
            fun g(at: Int) = gray[at].toDouble()
            val gx = -g(i - w - 1) - 2 * g(i - 1) - g(i + w - 1) + g(i - w + 1) + 2 * g(i + 1) + g(i + w + 1)
            val gy = -g(i - w - 1) - 2 * g(i - w) - g(i - w + 1) + g(i + w - 1) + 2 * g(i + w) + g(i + w + 1)
            val weight = 1 - 0.6 * (hypot(x - cx, y - cy) / far)
            if (abs(gx) + abs(gy) > EDGE) edges += weight
            total += weight
        }
        return if (total == 0.0) 0.0 else edges / total
    }
}

/** Models answer in their own shapes. Trimmed to the photo's, a result lines up with it (src/resultFrame.js). */
object ResultShape {
    private const val SAME = 0.01
    private const val MAX_TRIM = 0.15

    /** null: show it as it came, because it fits already or too much would be lost. */
    fun plan(result: PixelSize, photo: PixelSize): ShapePlan? {
        if (minOf(result.width, result.height, photo.width, photo.height) <= 0) return null
        val r = result.width.toDouble() / result.height
        val f = photo.width.toDouble() / photo.height
        val trim = 1 - min(r, f) / max(r, f)
        if (trim <= SAME || trim > MAX_TRIM) return null
        val w = if (r > f) round(result.height * f) else result.width
        val h = if (r > f) result.height else round(result.width / f)
        return ShapePlan(round((result.width - w) / 2.0), round((result.height - h) / 2.0), w, h, photo.width, photo.height)
    }

    private fun round(v: Double) = floor(v + 0.5).toInt()
}
