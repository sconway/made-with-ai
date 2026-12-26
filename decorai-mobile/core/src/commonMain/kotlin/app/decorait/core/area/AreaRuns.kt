package app.decorait.core.area

import app.decorait.core.design.Catalog
import app.decorait.core.design.PixelSize
import app.decorait.core.design.Versions
import app.decorait.core.image.ImageTools
import app.decorait.core.image.Pixels
import app.decorait.core.image.ResultShape
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.JobRequest
import okio.ByteString.Companion.toByteString
import kotlin.math.max
import kotlin.math.min

/** Removing or changing one area with a model: what's sent, and what's kept of the answer. */
internal class AreaRuns(private val api: Api, private val images: ImageTools) {
    class Made(val picture: ByteArray, /** Worth saying about it. */ val notice: String?)

    /** @param onServer the server's own copy of [picture], if it has one */
    suspend fun start(request: JobRequest, picture: ByteArray, onServer: String?, area: Mask): String {
        val size = workSize(images.size(picture) ?: throw unreadable())
        if (request.kind == JobRequest.ERASE) {
            val mask = images.png(AreaEdit.eraseMask(area, size.width, size.height)) ?: throw unreadable()
            return api.withPicture(onServer, { clean(picture, size) }) { photo -> api.withPicture(null, { mask }, "image/png") { api.startJob(request.copy(photo = photo, mask = it)).id } }
        }
        val words = request.instruction.orEmpty()
        // One of the pieces "Shop this look" lists has its name already.
        val target = if (request.mode == JobRequest.KEEP || AreaWords.removes(words)) request.target ?: name(picture, size, area) else null
        // The free model answers in its own shapes: sent in one, it has no reason to move the room.
        val shape = if (request.premium) null else Versions.nanoInputSize(size.width, size.height)
        if (target != null) {
            val named = request.copy(target = target)
            return if (shape == null) api.withPicture(onServer, { clean(picture, size) }) { api.startJob(named.copy(photo = it)).id }
            else api.withPicture(null, { jpeg(pixels(picture, shape)) }) { api.startJob(named.copy(photo = it)).id }
        }
        // Only the marked picture is read, so the clean one is named, not sent.
        val photo = onServer ?: "photo:${picture.toByteString().sha256().hex()}"
        return api.withPicture(null, { jpeg(AreaEdit.marked(pixels(picture, shape ?: size), area)) }) { api.startJob(request.copy(photo = photo, marked = it)).id }
    }

    /** Asked for by name, a model removes the thing; asked to remove "this", it cleans off the marker. */
    private suspend fun name(picture: ByteArray, size: PixelSize, area: Mask): String? {
        val marked = AreaEdit.marked(pixels(picture, within(size, 1024)), area)
        val part = AreaEdit.closeUp(area)?.let { part ->
            // Sharper than cutting it from the small picture, and no more than 768 across.
            val across = part.right - part.left
            val down = part.bottom - part.top
            val k = min(1.0, 768 / max(across * size.width, down * size.height))
            cut(pixels(picture, PixelSize(max(1, rounded(size.width * k)), max(1, rounded(size.height * k)))), part)
        }
        return try { api.identify(jpeg(marked, 85), part?.let { jpeg(it, 85) }) } catch (_: ApiException) { null }
    }

    private fun cut(p: Pixels, part: Box): Pixels {
        val x = (part.left * p.width).toInt()
        val y = (part.top * p.height).toInt()
        val w = max(1, rounded(part.right * p.width) - x)
        val h = max(1, rounded(part.bottom * p.height) - y)
        val out = ByteArray(w * h * 4)
        for (row in 0 until h) p.rgba.copyInto(out, row * w * 4, ((y + row) * p.width + x) * 4, ((y + row) * p.width + x + w) * 4)
        return Pixels(w, h, out)
    }

    /** Only the area changes: the rest is the picture it was made from. */
    fun finish(request: JobRequest, picture: ByteArray, result: ByteArray, area: Mask): Made {
        val size = workSize(images.size(picture) ?: throw unreadable())
        val got = images.size(result) ?: throw ApiException(null, "BAD_PICTURE", "The picture didn’t arrive whole. Please try again.")
        // Premium is sent the picture's own shape, and trims it a little.
        val plan = if (request.premium) ResultShape.plan(got, size) else null
        val answer = plan?.let { images.reshape(result, it) } ?: result
        val original = pixels(picture, size)
        val edited = pixels(answer, size)
        if (request.mode == JobRequest.KEEP) {
            // A listed piece's area is only a box: put back, it would bring the old wall and floor around the piece with it.
            if (request.target == null) AreaEdit.putAreaBack(original, edited, area)
            val more = if (!request.premium && AreaWords.removes(request.instruction.orEmpty())) "For a fully empty room, try Premium. Standard can leave wall art and large furniture behind." else null
            return Made(jpeg(edited), more)
        }
        val small = AreaEdit.workSize(size.width, size.height)
        val made = AreaEdit.putBack(original, edited, pixels(picture, small), pixels(answer, small), area)
        val notice = when {
            request.kind == JobRequest.ERASE -> if (made.changed < 0.15) "That area barely changed. Try painting over all of the item, including its edges." else null
            made.marker > 0.1 -> "The model left the highlight in place. Try again, or describe the item, such as “remove the floor lamp”."
            made.changed < 0.15 -> "The marked area barely changed. Try naming the item, such as “remove the floor lamp”."
            else -> null
        }
        return Made(jpeg(made.picture), notice)
    }

    private fun clean(picture: ByteArray, size: PixelSize) = if (images.size(picture) == size) picture else jpeg(pixels(picture, size))
    private fun pixels(bytes: ByteArray, size: PixelSize) = images.pixels(bytes, size) ?: throw unreadable()
    private fun jpeg(pixels: Pixels, quality: Int = 92) = images.jpeg(pixels, quality) ?: throw unreadable()

    companion object {
        fun within(size: PixelSize, edge: Int): PixelSize {
            val k = min(1.0, edge.toDouble() / max(size.width, size.height))
            return PixelSize(max(1, rounded(size.width * k)), max(1, rounded(size.height * k)))
        }
        /** The size area edits are made at: the picture's own, unless it was upscaled. */
        fun workSize(size: PixelSize) = within(size, Catalog.ROOM_PHOTO_MAX_EDGE)
        fun unreadable() = ApiException(null, "NO_SPACE", "This phone couldn’t open that picture. Close other apps and try again.")
    }
}
