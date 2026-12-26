package app.decorait.core.area

import app.decorait.core.design.PixelSize
import app.decorait.core.image.ImageTools
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.Outline
import app.decorait.core.net.fromDataUrl
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.max

/**
 * The outlines of what's in a picture, from the server. They cost it work, so
 * the last few pictures' are kept, for both editors. Used on the main thread.
 */
internal class Outliner(private val api: Api, private val images: ImageTools, private val worker: CoroutineDispatcher) {
    private val kept = LinkedHashMap<String, MutableMap<String, List<Segment>>>()

    fun known(pictureId: String, set: String): List<Segment>? = kept[pictureId]?.get(set)

    fun forget() = kept.clear()

    /** What's sent: the picture, small. */
    suspend fun small(picture: ByteArray, size: PixelSize): ByteArray =
        withContext(worker) { AreaRuns.within(size, EDGE).let { images.pixels(picture, it) }?.let { images.jpeg(it, 85) } } ?: throw AreaRuns.unreadable()

    /** @param set "surfaces", "things" or "arrange" */
    suspend fun find(pictureId: String, set: String, small: ByteArray): List<Segment> {
        known(pictureId, set)?.let { return it }
        val answer = withTimeoutOrNull(TIMEOUT_MS) { api.withPicture(null, { small }) { api.outlines(it, set) } } ?: throw ApiException(null, "TIMEOUT", "")
        return withContext(worker) { answer.mapIndexedNotNull(::segment) }.also {
            // The one asked about last goes last.
            val sets = kept.remove(pictureId) ?: mutableMapOf()
            kept[pictureId] = sets
            sets[set] = it
            if (kept.size > KEPT) kept.remove(kept.keys.first())
        }
    }

    private fun segment(index: Int, o: Outline): Segment? {
        val png = fromDataUrl(o.png) ?: return null
        val size = images.size(png) ?: return null
        val gh = max(1, (GRID * size.height.toDouble() / size.width + 0.5).toInt())
        val p = images.pixels(png, PixelSize(GRID, gh)) ?: return null
        return Segment("${o.label}-$index", o.label.ifBlank { "area" }, BooleanArray(GRID * gh) { p.rgba.u(it * 4) > 127 }, GRID, gh, png)
    }

    companion object {
        const val SURFACES = "surfaces"
        const val THINGS = "things"
        const val ARRANGE = "arrange"
        private const val EDGE = 1024
        private const val TIMEOUT_MS = 40_000L
        private const val GRID = 200
        private const val KEPT = 3
    }
}
