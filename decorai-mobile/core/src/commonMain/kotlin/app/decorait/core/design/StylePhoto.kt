package app.decorait.core.design

import app.decorait.core.image.Pixels
import kotlin.math.floor
import kotlin.math.sqrt

/** A room to try without a photo of your own. Its picture comes with the app. */
data class SampleRoom(val id: String, val label: String, val kind: String, val name: String, /** In the app's samples. */ val file: String, val alt: String) {
    /** For a screen reader. */
    val spoken get() = "Try the sample ${label.lowercase()}: $alt"
}

/** One room before and after. The pictures come with the app, among its samples. */
data class RoomExample(val before: String, val beforeAlt: String, val after: String, val afterAlt: String, val style: String)

/** "Your photo": a room whose look to match, picked like any other style (the web app's src/referenceStyle.js). */
object StylePhoto {
    const val ID = Catalog.STYLE_PHOTO_ID
    internal const val SAMPLE = 32

    /** Up to four colors that read as the photo, the most common first. Only for show. */
    internal fun colors(pixels: Pixels, count: Int = 4): List<String> {
        class Bucket(var n: Int = 0, var r: Double = 0.0, var g: Double = 0.0, var b: Double = 0.0)
        val rgba = pixels.rgba
        fun c(i: Int) = rgba[i].toInt() and 255
        val buckets = linkedMapOf<Int, Bucket>()
        for (i in 0..rgba.size - 4 step 4) {
            if (c(i + 3) < 128) continue
            // Close shades share a bucket.
            val bucket = buckets.getOrPut(((c(i) shr 4) shl 8) or ((c(i + 1) shr 4) shl 4) or (c(i + 2) shr 4)) { Bucket() }
            bucket.n += 1; bucket.r += c(i); bucket.g += c(i + 1); bucket.b += c(i + 2)
        }
        val ranked = buckets.values.sortedByDescending { it.n }.map { doubleArrayOf(it.r / it.n, it.g / it.n, it.b / it.n) }
        fun apart(a: DoubleArray, b: DoubleArray) = sqrt((0..2).sumOf { (a[it] - b[it]) * (a[it] - b[it]) })
        val picked = mutableListOf<DoubleArray>()
        for (gap in listOf(48, 24, 0)) for (color in ranked) {
            if (picked.size >= count) break
            if (picked.none { it === color || apart(it, color) < gap }) picked += color
        }
        return picked.map { p -> "#" + p.joinToString("") { floor(it + 0.5).toInt().toString(16).padStart(2, '0') } }
    }
}
