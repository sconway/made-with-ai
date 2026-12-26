package app.decorait.core

import app.decorait.core.auth.Session
import app.decorait.core.design.Catalog
import app.decorait.core.design.RoomNames
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.AppConfig
import app.decorait.core.net.RoomDetail
import app.decorait.core.net.RoomVersion
import app.decorait.core.net.SavedDesign
import app.decorait.core.store.Pictures
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

enum class LibraryTab(val label: String) { ROOMS("Rooms"), DESIGNS("Designs") }

/** A room or a design. [picture]: its address, for [LibraryModel.picture]. */
data class KeptItem(val id: String, val name: String, val line: String, val picture: String?, internal val text: String = name)

/** A design up close, before it's opened. [prompt]: what it was made from, in words. */
data class DesignDetails(val item: KeptItem, val rows: List<DetailRow>, val prompt: String?, internal val design: SavedDesign)

data class LibraryState(
    val signedIn: Boolean = false,
    /** False: this server keeps designs, but no rooms. */
    val roomsEnabled: Boolean = false,
    val tab: LibraryTab = LibraryTab.ROOMS,
    /** null until they've been read. */
    val all: List<KeptItem>? = null,
    /** How many designs are kept, and what happens at the limit. */
    val status: String? = null,
    val total: Int = 0,
    val loading: Boolean = false,
    val failed: Boolean = false,
    val query: String = "",
    val matches: List<KeptItem> = emptyList(),
    /** The design being looked at, in place of the list. */
    val details: DesignDetails? = null,
    val openingId: String? = null,
    val error: String? = null,
    /** Set once something has opened, for the app to show it; then call [LibraryModel.shown]. */
    val opened: Boolean = false,
) {
    val items get() = if (query.isBlank()) all.orEmpty() else matches
    /** Past a dozen. */
    val offersSearch get() = maxOf(total, all?.size ?: 0) > SEARCH_FROM
    val hasMore get() = all != null && all.size < total
    val emptyTitle get() = when {
        !signedIn -> "Sign in to see your library"
        failed -> "Your ${tab.label.lowercase()} didn’t load"
        query.isNotBlank() -> "Nothing matches “${query.trim()}”"
        tab == LibraryTab.ROOMS -> "No rooms yet"
        else -> "No designs yet"
    }
    val emptyText get() = when {
        !signedIn -> "The designs you save are kept here, free, on any device."
        failed -> "Check your connection and try again."
        query.isNotBlank() -> "Try fewer words, or clear the search to see everything."
        tab == LibraryTab.ROOMS -> "Save a design and its room is kept here, ready to pick up again on any device."
        else -> "Redesign a room and save the versions you like. They’re kept here."
    }
    /** What to ask before deleting one. */
    val deleteWarning get() = if (tab == LibraryTab.ROOMS) "Its photo is deleted; its versions stay in Designs. This can’t be undone." else "This can’t be undone."

    internal companion object { const val SEARCH_FROM = 12 }
}

/** Everything the account keeps: rooms and saved designs. Drawn by both apps. */
class LibraryModel internal constructor(
    private val scope: CoroutineScope,
    private val worker: CoroutineDispatcher,
    private val session: StateFlow<Session?>,
    private val api: Api,
    private val pictures: Pictures,
    private val redesign: RedesignModel,
    private val config: suspend () -> AppConfig,
    private val words: Words,
) {
    private val _state = MutableStateFlow(LibraryState(signedIn = session.value != null))
    val state: StateFlow<LibraryState> = _state.asStateFlow()
    private var loading: Job? = null
    private var opening: Job? = null
    private var designs = emptyMap<String, SavedDesign>()

    init {
        scope.launch {
            var user = session.value?.userId
            session.collect { s ->
                // Another account's library is never on show.
                if (s?.userId != user) { user = s?.userId; clear() }
                _state.update { it.copy(signedIn = s != null) }
            }
        }
    }

    /** The library came on screen: what's there may have changed on another device. */
    fun refresh() = load(_state.value.tab)

    fun show(tab: LibraryTab) {
        if (tab != _state.value.tab) _state.update { LibraryState(it.signedIn, it.roomsEnabled, tab) }
        load(tab)
    }

    private fun load(tab: LibraryTab) {
        if (!_state.value.signedIn) return
        loading?.cancel()
        _state.update { it.copy(loading = true, failed = false, error = null) }
        loading = scope.launch {
            try {
                val rooms = config().roomsEnabled
                val now = if (rooms) tab else LibraryTab.DESIGNS
                _state.update { if (it.tab == now) it.copy(roomsEnabled = rooms) else LibraryState(it.signedIn, rooms, now, loading = true) }
                if (now == LibraryTab.ROOMS) {
                    val list = api.rooms().map { KeptItem(it.id, it.name, RoomNames.cardLine(it.versionCount, it.fengShuiScore, words.day(it.updatedAt)), it.coverUrl) }
                    _state.update { it.copy(all = list, total = list.size) }
                } else {
                    page(0)
                }
                _state.update { search(it) }
                if (_state.value.query.isNotBlank()) readAll()
            } catch (_: ApiException) {
                // What's shown stays; with nothing to show, say so.
                _state.update { if (it.all == null) it.copy(failed = true) else it.copy(error = "That didn’t load. Check your connection and try again.") }
            } finally {
                if (loading == coroutineContext[Job]) _state.update { it.copy(loading = false) }
            }
        }
    }

    private suspend fun page(offset: Int) {
        val page = api.designs(offset, PAGE)
        if (offset == 0) designs = emptyMap()
        // One saved meanwhile shifts the pages: never show a design twice.
        val news = page.designs.filter { it.id !in designs }
        designs = designs + news.associateBy { it.id }
        val items = news.map { KeptItem(it.id, LibraryText.designName(it), LibraryText.designLine(it, words.day(it.createdAt)), it.imageUrl, LibraryText.searchable(it)) }
        _state.update {
            val all = if (offset == 0) items else it.all.orEmpty() + items
            it.copy(all = all, total = if (page.designs.size < PAGE) all.size else page.total, status = LibraryText.designsStatus(page))
        }
    }

    /** The end of the list is near. */
    fun loadMore() {
        val s = _state.value
        if (s.loading || !s.hasMore || s.tab != LibraryTab.DESIGNS || s.query.isNotBlank()) return
        more { page(_state.value.all.orEmpty().size) }
    }

    private fun more(read: suspend () -> Unit) {
        _state.update { it.copy(loading = true, error = null) }
        loading = scope.launch {
            try { read() } catch (_: ApiException) {
                _state.update { it.copy(error = "The rest didn’t load. Check your connection and try again.") }
            } finally {
                if (loading == coroutineContext[Job]) _state.update { it.copy(loading = false) }
            }
        }
    }

    fun search(text: String) {
        _state.update { search(it.copy(query = text)) }
        val s = _state.value
        if (s.query.isNotBlank() && s.hasMore && !s.loading) more { readAll() }
    }

    /** Search looks through every design. */
    private suspend fun readAll() {
        while (_state.value.run { tab == LibraryTab.DESIGNS && hasMore }) {
            val before = _state.value.all?.size
            page(before ?: 0)
            _state.update { search(it) }
            if (_state.value.all?.size == before) break
        }
    }

    /** Every word, in any order. */
    private fun search(s: LibraryState): LibraryState {
        val wanted = words.fold(s.query).split(' ').filter { it.isNotBlank() }
        return s.copy(matches = if (wanted.isEmpty()) emptyList() else s.all.orEmpty().filter { item -> words.fold(item.text).let { text -> wanted.all { it in text } } })
    }

    /** A card's picture as a file, downloaded the first time only. null if it can't be had. */
    suspend fun picture(url: String): String? = try {
        withContext(worker) { pictures.file(url).toString() }
    } catch (_: ApiException) { null }

    // ── Opening ─────────────────────────────────────────────────────────────

    /** A design's card: what's known about it, with "Open in results" ([open]) and "Delete" ([delete]). */
    fun look(id: String) {
        val design = designs[id] ?: return
        _state.update { s ->
            val item = s.all?.find { it.id == id } ?: return@update s
            s.copy(details = DesignDetails(item, LibraryText.details(design, words.shortDay(design.createdAt)), design.prompt?.trim()?.ifEmpty { null }, design), error = null)
        }
    }

    /** "All designs". */
    fun closeDetails() = _state.update { it.copy(details = null, error = null) }

    /** A room with its newest version on show; a design in its room, or on its own if it has none. */
    fun open(id: String) {
        val tab = _state.value.tab
        if (_state.value.openingId != null) return
        // The list may have been read again since, and be shorter.
        val design = _state.value.details?.design?.takeIf { it.id == id } ?: designs[id]
        if (!redesign.startOpening()) return _state.update { it.copy(error = "Your last design is still being made or saved. Try again when it’s done.") }
        _state.update { it.copy(openingId = id, error = null) }
        opening = scope.launch {
            try {
                if (tab == LibraryTab.ROOMS) openRoom(api.room(id), null) else openDesign(design ?: return@launch)
                _state.update { it.copy(opened = true, details = null) }
            } catch (e: ApiException) {
                _state.update { it.copy(error = if (e.code in OWN_WORDS) e.message else "That ${if (tab == LibraryTab.ROOMS) "room" else "design"} didn’t open. Try again in a moment.") }
            } finally {
                redesign.stopOpening()
                _state.update { it.copy(openingId = null) }
            }
        }
    }

    fun shown() = _state.update { it.copy(opened = false) }

    private suspend fun openDesign(design: SavedDesign) {
        if (design.roomId != null && _state.value.roomsEnabled) {
            val room = try { api.room(design.roomId) } catch (e: ApiException) { if (e.status == 404) null else throw e }
            if (room != null && room.versions.any { it.designId == design.id }) return openRoom(room, design.id)
        }
        // With no room, it's its own starting photo.
        val bytes = bytes(design.imageUrl)
        val meta = buildJsonObject {
            put("prompt", design.prompt); put("model", design.model); put("sourceType", design.sourceType)
            design.metadata?.let { put("metadata", it) }
        }
        redesign.open(null, null, bytes, listOf(Triple(bytes, 1, RoomVersion(design.id, meta))), null, null)
    }

    private suspend fun openRoom(room: RoomDetail, designId: String?) {
        if (room.versions.isEmpty()) throw ApiException(null, "EMPTY", "This room’s versions are no longer in your library.")
        // The phone keeps the newest few; the rest stay in the room on the account.
        val numbered = room.versions.mapIndexed { i, v -> i + 1 to v }
        val picked = numbered.find { it.second.designId == designId }
        var kept = numbered.takeLast(Catalog.MAX_STORED_VERSIONS)
        if (picked != null && picked !in kept) kept = listOf(picked) + kept.drop(1)
        val (original, versions) = coroutineScope {
            val photo = async { bytes(room.originalUrl) }
            val all = kept.map { (n, v) -> async { Triple(bytes(v.imageUrl), n, v) } }.awaitAll()
            photo.await() to all
        }
        val older = numbered.size - kept.size
        val notice = listOfNotNull(
            if (older > 0) "Showing ${kept.size} of this room’s ${numbered.size} versions. The others are still in it on decorait.app." else null,
            if (room.missing == 1) "1 older version is no longer in your library, so it isn’t shown." else if (room.missing > 1) "${room.missing} older versions are no longer in your library, so they aren’t shown." else null,
        ).joinToString(" ").ifEmpty { null }
        redesign.open(room.id, room.name, original, versions, designId, notice)
    }

    private suspend fun bytes(url: String?): ByteArray {
        url ?: throw ApiException(null, "NO_PICTURE", "The picture didn’t arrive. Please try again.")
        return withContext(worker) { pictures.bytes(url) } ?: throw ApiException(null, "NO_SPACE", "This phone is out of space. Free some up and try again.")
    }

    // ── Deleting ────────────────────────────────────────────────────────────

    /** The apps ask first ([LibraryState.deleteWarning]). */
    fun delete(id: String) {
        val tab = _state.value.tab
        _state.update { it.copy(error = null) }
        scope.launch {
            try {
                try {
                    if (tab == LibraryTab.ROOMS) api.deleteRoom(id) else api.deleteDesign(id)
                } catch (e: ApiException) {
                    if (e.status != 404) throw e // gone already
                }
                if (tab == LibraryTab.ROOMS) redesign.roomDeleted(id) else redesign.designDeleted(id)
                if (_state.value.tab == tab) {
                    _state.update { s -> search(s.copy(details = s.details?.takeIf { it.item.id != id }, all = s.all?.filter { it.id != id }, total = maxOf(0, s.total - 1))) }
                    load(tab)
                }
            } catch (_: ApiException) {
                _state.update { it.copy(error = "That ${if (tab == LibraryTab.ROOMS) "room" else "design"} wasn’t deleted. Try again in a moment.") }
            }
        }
    }

    private fun clear() {
        loading?.cancel()
        designs = emptyMap()
        _state.update { LibraryState(roomsEnabled = it.roomsEnabled) }
    }

    /** Signing out: no picture of theirs stays on the phone. */
    internal suspend fun forget() {
        opening?.cancelAndJoin()
        clear()
        withContext(worker) { pictures.clear() }
    }

    private companion object {
        const val PAGE = 24
        val OWN_WORDS = setOf("EMPTY", "NO_SPACE", "BAD_PICTURE")
    }
}
