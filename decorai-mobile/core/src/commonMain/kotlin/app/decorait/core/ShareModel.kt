package app.decorait.core

import app.decorait.core.auth.Session
import app.decorait.core.design.Catalog
import app.decorait.core.design.RoomNames
import app.decorait.core.design.Shop
import app.decorait.core.design.ShopConfig
import app.decorait.core.image.DesignSheet
import app.decorait.core.image.ImageTools
import app.decorait.core.image.ShapePlan
import app.decorait.core.image.ShareCard
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.AppConfig
import app.decorait.core.store.writeWhole
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okio.FileSystem
import okio.IOException
import okio.Path

data class ShareLink(val id: String, /** Without "https://". */ val address: String, val line: String)

data class ShareState(
    val open: Boolean = false,
    /** The before-and-after picture, as a JPEG file: exactly what will leave the phone. */
    val card: String? = null,
    /** Goes along with the picture. */
    val message: String = "",
    val error: String? = null,
    val notice: String? = null,
    val signedIn: Boolean = false,
    /** Does this server offer links? */
    val offersLinks: Boolean = false,
    /** The link for this design, once there is one. */
    val link: String? = null,
    val linkId: String? = null,
    /** A link is being made or taken down. */
    val busy: Boolean = false,
    val links: List<ShareLink> = emptyList(),
    val limit: Int = 0,
) {
    val linksTitle get() = "Your shared links (${links.size} of $limit)"
}

/** Sending a design out: as a picture, which uploads nothing, or as a public link. Drawn by both apps. */
class ShareModel internal constructor(
    private val scope: CoroutineScope,
    private val worker: CoroutineDispatcher,
    private val session: StateFlow<Session?>,
    private val api: Api,
    private val redesign: RedesignModel,
    private val images: ImageTools,
    private val fs: FileSystem,
    private val dir: Path,
    private val site: String,
    private val config: suspend () -> AppConfig,
    private val words: Words,
    private val stylePhotos: (String) -> ByteArray?,
) {
    private val _state = MutableStateFlow(ShareState())
    val state: StateFlow<ShareState> = _state.asStateFlow()
    private var pictures: RedesignModel.Shared? = null
    private var card: ByteArray? = null
    private var working: Job? = null
    /** Links made since the app started, by version. */
    private val made = mutableMapOf<String, Pair<String, String>>()

    fun open() {
        working?.cancel()
        card = null
        _state.value = ShareState(open = true, signedIn = session.value != null)
        working = scope.launch {
            val p = redesign.pictures()
            pictures = p
            val path = p?.let { withContext(worker) { draw(it) } }
            if (path == null) return@launch _state.update { it.copy(error = "We couldn’t build the picture to share. Save the picture to your phone instead.") }
            val said = if (p.before != null) "Before and after: my room, redesigned with DecorAIt." else "A room design I made with DecorAIt."
            _state.update { it.copy(card = path, message = "$said $site", link = made[p.id]?.second, linkId = made[p.id]?.first) }
            try { _state.update { s -> s.copy(offersLinks = config().shareLinksEnabled) } } catch (_: ApiException) { }
            loadLinks()
        }
    }

    fun close() {
        working?.cancel()
        pictures = null
        card = null
        _state.value = ShareState()
    }

    private fun draw(p: RedesignModel.Shared): String? {
        val after = images.size(p.after) ?: return null
        val before = p.before?.let(images::size)
        val made = images.card(listOfNotNull(p.before.takeIf { before != null }, p.after), ShareCard.card(before, after, site.substringAfter("://"))) ?: return null
        card = made
        return write(if (before != null) "decorait-before-after.jpg" else "decorait-design.jpg", made)
    }

    private fun write(name: String, bytes: ByteArray): String? = (dir / name).takeIf { writeWhole(fs, it) { bytes } }?.toString()

    /** The version on show as a JPEG file named after its room, for the phone's photos. null if it can't be made. */
    suspend fun picture(): String? {
        val p = redesign.pictures() ?: return null
        return withContext(worker) {
            val isJpeg = p.after.size > 2 && p.after[0] == 0xFF.toByte() && p.after[1] == 0xD8.toByte()
            val jpeg = if (isJpeg) p.after else images.size(p.after)?.let { images.reshape(p.after, ShapePlan(0, 0, it.width, it.height, it.width, it.height)) }
            jpeg?.let { write(RoomNames.fileName(p.name, "jpg", "decorait-design.jpg"), it) }
        }
    }

    /**
     * The design sheet: a one-page PDF of the version on show, named after its
     * room. Made here, with nothing downloaded. null if it can't be made.
     */
    suspend fun sheet(): String? {
        val p = redesign.pictures() ?: return null
        val shop = try { config().shop } catch (_: ApiException) { ShopConfig() }
        val named = LibraryText.string(p.metadata, "styleName")
        val style = Catalog.styles.find { it.name == named }
        val photo = if (named == Catalog.STYLE_PHOTO_NAME) p.stylePhoto else style?.let { withContext(worker) { stylePhotos(it.id) } }
        return withContext(worker) {
            val after = images.size(p.after) ?: return@withContext null
            val before = p.before?.let(images::size)
            val sample = photo?.let(images::size)
            val content = DesignSheet.content(p.metadata, style, Shop.list(p.metadata, p.pieces, shop))
            val (day, iso) = words.fullDay()
            val (plan, links) = DesignSheet.plan(content, before, after, sample, day, site) { text, size, weight -> images.widthOf(text, size, weight, serif = weight == DesignSheet.SERIF) }
            val page = images.card(listOfNotNull(p.before.takeIf { before != null }, p.after, photo.takeIf { sample != null }), plan) ?: return@withContext null
            write(RoomNames.fileName(p.name, "pdf", "decorait-design-$iso.pdf"), DesignSheet.pdf(page, plan.width, plan.height, links, content.title))
        }
    }

    // ── Links ───────────────────────────────────────────────────────────────

    /** Publish the picture. Only the drawn picture is sent, never the photo. */
    fun createLink() {
        val p = pictures ?: return
        val drawn = card ?: return
        change {
            val preview = withContext(worker) {
                val before = p.before?.let(images::size)
                images.size(p.after)?.let { images.card(listOfNotNull(p.before.takeIf { before != null }, p.after), ShareCard.linkPreview(before, it)) }
            } ?: throw ApiException(null, null, "We couldn’t build the picture for the link. Please try again.")
            val link = api.createLink(drawn, preview)
            made[p.id] = link.id to link.url
            _state.update { it.copy(link = link.url, linkId = link.id) }
            loadLinks()
        }
    }

    /** "Stop sharing": it no longer opens for anyone. */
    fun stop(id: String) = change {
        try { api.deleteLink(id) } catch (e: ApiException) { if (e.status != 404) throw e }
        made.entries.removeAll { it.value.first == id }
        _state.update { it.copy(notice = "Link taken down. It no longer opens for anyone.", link = if (it.linkId == id) null else it.link, linkId = it.linkId.takeIf { l -> l != id }) }
        loadLinks()
    }

    private fun change(block: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null, notice = null) }
        working = scope.launch {
            try { block() } catch (e: ApiException) { _state.update { it.copy(error = e.message) } } finally { _state.update { it.copy(busy = false) } }
        }
    }

    /** Only a convenience: nothing is said when they don't load. */
    private suspend fun loadLinks() {
        if (!_state.value.offersLinks || session.value == null) return
        try {
            val all = api.sharedLinks()
            _state.update {
                it.copy(limit = all.limit, links = all.shares.map { l ->
                    ShareLink(l.id, l.url.substringAfter("://"), listOfNotNull(words.day(l.createdAt), if (l.views == 1) "1 view" else "${l.views} views").joinToString(" · "))
                })
            }
        } catch (_: ApiException) { }
    }

    internal suspend fun forget() {
        working?.cancelAndJoin()
        close()
        made.clear()
        withContext(worker) { try { fs.deleteRecursively(dir) } catch (_: IOException) { } }
    }
}
