package app.decorait.core

import app.decorait.core.area.AreaRuns
import app.decorait.core.area.Mask
import app.decorait.core.auth.Session
import app.decorait.core.design.Catalog
import app.decorait.core.design.FengShui
import app.decorait.core.design.FengShuiReport
import app.decorait.core.design.NamedColor
import app.decorait.core.design.Palettes
import app.decorait.core.design.Piece
import app.decorait.core.design.PixelSize
import app.decorait.core.design.RoomAnswer
import app.decorait.core.design.RoomChange
import app.decorait.core.design.RoomCheck
import app.decorait.core.design.RoomNames
import app.decorait.core.design.Shop
import app.decorait.core.design.StylePhoto
import app.decorait.core.design.Versions
import app.decorait.core.image.EmptyRoom
import app.decorait.core.image.ImageTools
import app.decorait.core.image.ResultShape
import app.decorait.core.image.ShapePlan
import app.decorait.core.image.heavy
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.AppConfig
import app.decorait.core.net.Job as PictureJob
import app.decorait.core.net.JobRequest
import app.decorait.core.net.PaletteChoice
import app.decorait.core.net.RoomVersion
import app.decorait.core.net.json
import app.decorait.core.store.RedesignStore
import app.decorait.core.store.RunNote
import app.decorait.core.store.StoredRedesign
import app.decorait.core.store.StoredRun
import app.decorait.core.store.StoredVersion
import app.decorait.core.store.VersionMeta
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import kotlin.math.sqrt
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

enum class RedesignStep { HOME, OPTIONS, QUICK_EDIT, RESULT }

/** What to do with a room that has furniture in it. */
enum class Approach(val id: String, val title: String, val detail: String) {
    REARRANGE("keep-existing", "Rearrange what’s there", "Move your current furniture around. Nothing added or removed."),
    ADD("add-new", "Add to what’s there", "Keep your furniture and add new pieces to fill the space out."),
    START_OVER("start-fresh", "Start over", "Clear the room out and furnish it with completely new pieces."),
}

/** The photo or a version of it. [path] is its file. */
data class Picture(val id: String, val label: String, val path: String, /** What made it can be asked for again. */ val canRetake: Boolean = false,
    /** In the account's designs. */ val saved: Boolean = false, val fromLibrary: Boolean = false,
    /** What the library says about it. */ internal val metadata: JsonObject? = null, /** What's in it; null until that's known. */ internal val pieces: List<Piece>? = null,
    /** The report on it, once there is one. */ internal val fengShui: FengShuiReport? = null,
    /** How it isn't the same room, unless they said that's fine. */ internal val roomChanges: List<RoomChange> = emptyList())

/** What the button under "What would you change?" does. */
enum class NextStep(val label: String) { CHANGE("Apply change"), TAKE("Another take"), NEW("New version") }

data class RedesignState(
    val step: RedesignStep = RedesignStep.HOME,
    val signedIn: Boolean = false,
    val openingPhoto: Boolean = false,
    /** The room's photo; null until there is one. */
    val photo: Picture? = null,
    val roomEmpty: Boolean = false,
    val approach: Approach? = null,
    val styleId: String? = null,
    /** "Your photo" among the styles, once one is picked: its file. */
    val stylePhoto: String? = null,
    internal val stylePhotoId: String? = null,
    internal val stylePhotoColors: List<String> = emptyList(),
    val openingStylePhoto: Boolean = false,
    /** Why a picked one can't be used. */
    val stylePhotoProblem: String? = null,
    val paletteId: String = Palettes.STYLE_ID,
    /** "Your colors", as picked. */
    val customHexes: List<String> = emptyList(),
    /** Ids of Catalog.roomItems. */
    val items: Set<String> = emptySet(),
    val premium: Boolean = false,
    /** Oldest first. */
    val versions: List<Picture> = emptyList(),
    /** null is the newest. */
    val shownId: String? = null,
    /** What the divider compares with; null is the photo. */
    val compareId: String? = null,
    /** "What would you change?" */
    val change: String = "",
    /** What to change in the photo as it is, instead of redesigning it. Kept until it's been made. */
    val quickEdit: String = "",
    /** Its own switch: off each time Quick Edit opens. */
    val quickEditPremium: Boolean = false,
    val generating: Boolean = false,
    /** While generating: what to say, and the picture it starts from. */
    val makingTitle: String = "",
    val makingFrom: Picture? = null,
    val error: String? = null,
    /** "Try again" goes on with the same run, or starts it over. */
    val canRetry: Boolean = false,
    val canTryBackup: Boolean = false,
    /** What the box held when the run that "Try again" repeats was started. */
    val failedChange: String = "",
    /** A room from the library is on its way here. */
    val openingRoom: Boolean = false,
    // ── Saving ──
    val roomsEnabled: Boolean = false,
    val roomId: String? = null,
    /** The room's, or typed before it has been saved. */
    val name: String? = null,
    val suggestedName: String = "",
    val saving: Boolean = false,
    /** The version being made HD. Everything else can go on meanwhile. */
    val upscalingId: String? = null,
    /** Versions that are HD already. */
    internal val hd: Set<String> = emptySet(),
    /** Furniture is being put in its new places ([ArrangeModel]). */
    val arranging: Boolean = false,
    /** What isn't on the account, with "Try again" ([RedesignModel.retrySave]). */
    val saveProblem: String? = null,
    /** Good to know, until the next thing happens. */
    val notice: String? = null,
) {
    /** The photo and every version of it, oldest first. */
    val pictures get() = listOfNotNull(photo) + versions
    /** null until there's a version. The photo itself can be picked too. */
    val shown get() = if (versions.isEmpty()) null else pictures.find { it.id == shownId } ?: versions.last()
    /** null when the photo is on show: it isn't compared with anything. */
    val before get() = if (shown?.id == photo?.id) null else versions.find { it.id == compareId && it.id != shown?.id } ?: photo
    /** What the picture on show can be compared with. */
    val comparable get() = pictures.filter { it.id != shown?.id }

    // ── Saving ──
    /** The heading: null when there's nothing to name, such as a design opened on its own. */
    val roomName get() = when {
        roomId != null -> name
        !roomsEnabled || versions.all { it.fromLibrary } -> null
        else -> name ?: suggestedName
    }
    /** Is there a version on show to save or share? The photo isn't one. */
    val showsVersion get() = shown != null && shown?.id != photo?.id
    val canSave get() = showsVersion && shown?.saved == false && !saving
    val saveLabel get() = if (shown?.saved == true) "Saved to my designs" else if (saving) "Saving…" else "Save to my designs"
    // ── Upscale ──
    private val upscaling get() = upscalingId != null && upscalingId == shown?.id
    private val isHd get() = !upscaling && shown?.id in hd
    /** One at a time. */
    val canUpscale get() = showsVersion && !generating && !openingRoom && upscalingId == null && !isHd
    val upscaleLabel get() = if (upscaling) "Upscaling…" else if (isHd) "HD" else "Upscale"
    /** For a screen reader. */
    val upscaleDescription get() = shown?.label.orEmpty().let { if (upscaling) "Upscaling $it to HD" else if (isHd) "$it is in HD" else "Upscale $it to HD" }
    /** Starting another room would lose these: ask first. */
    val unsaved get() = versions.count { !it.saved }
    val unsavedWarning get() = if (unsaved == 1) "1 version here isn’t saved to your designs. It will be removed from this phone." else "$unsaved versions here aren’t saved to your designs. They will be removed from this phone."
    /** Something here would be cut short by another room. */
    val busy get() = generating || openingPhoto || openingRoom || saving || arranging

    // ── Colors and items ──
    val matchesPhoto get() = styleId == StylePhoto.ID
    private val palette get() = Palettes.resolve(paletteId, customHexes)
    val paletteSummary get() = if (palette == null && matchesPhoto) Palettes.FROM_PHOTO else Palettes.summary(palette)
    val paletteTiles get() = Palettes.tiles(Catalog.styles.find { it.id == styleId }, customHexes, stylePhotoColors.takeIf { matchesPhoto })
    val picksColors get() = paletteId == Palettes.CUSTOM_ID
    val customColors get() = customHexes.map { NamedColor(Palettes.nameForHex(it) ?: it, it) }
    val canAddColor get() = customHexes.size < Catalog.MAX_CUSTOM_COLORS
    /** Rearranging adds nothing, so there is nothing to pick. */
    val showsItems get() = roomEmpty || approach != Approach.REARRANGE
    val itemsSummary get() = when (items.size) {
        // Starting over with nothing picked really does mean an emptied room.
        0 -> if (!roomEmpty && approach == Approach.START_OVER) "None" else "Designer’s choice"
        1 -> "1 item"
        else -> "${items.size} items"
    }
    val itemsHint get() = when {
        roomEmpty -> "Optional. Pick anything you’d like included in the design."
        approach == Approach.ADD -> "Optional. Pick new items to add to your existing furniture."
        approach == Approach.START_OVER -> "Optional. Pick items to replace your existing furniture. With none, the room is left empty."
        else -> "Optional. Pick anything you’d like included, or leave it to us."
    }

    // ── The same room? ──
    /** "Room changed", on the version on show: what about it. null when there's nothing to say. */
    val roomNote get() = shown?.roomChanges?.takeIf { it.isNotEmpty() && !generating }?.let(RoomCheck::note)
    /** Only what can be taken again can be tried again. */
    val canRedoRoom get() = shown?.canRetake == true
    val redoRoomCost get() = if (canRedoRoom && premium) "Uses one premium generation." else null

    // ── The next version ──
    val next get() = if (change.isNotBlank()) NextStep.CHANGE else if (shown?.canRetake == true) NextStep.TAKE else NextStep.NEW
    /** After a failure "Try again" covers it, until something else is typed. */
    val offersNext get() = !canRetry || change.trim() != failedChange
    // ── Quick Edit ──
    private val quickEditFailed get() = canRetry && quickEdit.trim() == failedChange
    val canApplyQuickEdit get() = quickEdit.isNotBlank() && !generating
    /** One button does both: the words are still in the box. */
    val quickEditLabel get() = if (quickEditFailed) "Try again" else "Apply edit"
    internal val retriesQuickEdit get() = quickEditFailed

    /** Said when the next change won't build on the newest version. */
    val baseNote get() = when (shown?.id) {
        null, versions.lastOrNull()?.id -> null
        photo?.id -> "Your next change starts again from your original photo."
        else -> "Your next change builds on ${shown?.label}, not the latest."
    }
}

/** A room from its photo to its versions. Drawn by both apps. */
class RedesignModel internal constructor(
    private val scope: CoroutineScope,
    /** For files and pictures, off the main thread. */
    worker: CoroutineDispatcher,
    private val session: StateFlow<Session?>,
    private val api: Api,
    private val store: RedesignStore,
    private val images: ImageTools,
    private val config: suspend () -> AppConfig,
    private val words: Words,
    /** Offer more premium designs, if they're on sale here. */
    private val onOut: () -> Unit,
    private val onSpent: () -> Unit,
) {
    /** One thing at a time, so two changes to the room's file never cross. */
    private val worker = worker.limitedParallelism(1)
    private val _state = MutableStateFlow(RedesignState(signedIn = session.value != null))
    val state: StateFlow<RedesignState> = _state.asStateFlow()
    private var running: Job? = null
    private var lastRun: StoredRun? = null
    private var savingJob: Job? = null
    /** A version Save was picked for that didn't reach the account. */
    private var unsavedId: String? = null
    private val roomLock = Mutex()
    private var upscaling: Job? = null
    /** Is the picture in this file large enough to be HD? */
    private val large = mutableMapOf<String, Boolean>()
    private val areas = AreaRuns(api, images)
    internal enum class AreaRun { STARTED, FAILED, OVER }
    /** The area editor's: told how a change to one area goes. */
    internal var onArea: (AreaRun) -> Unit = { }
    /** The room's checker: told of a version that may not be the same room, what it began from, and what was asked for. */
    internal var onMade: (id: String, baseId: String, asked: String?) -> Unit = { _, _, _ -> }
    internal var areaIsOpen: () -> Boolean = { false }

    init {
        scope.launch {
            var user = session.value?.userId
            session.collect { s ->
                // Signed out by the server, then in as someone else: not their room.
                if (s != null && user != null && s.userId != user) forget()
                user = s?.userId ?: user
                _state.update { it.copy(signedIn = s != null) }
            }
        }
        scope.launch {
            try { config().let { c -> _state.update { it.copy(roomsEnabled = c.roomsEnabled) } } } catch (_: ApiException) { /* rooms can wait */ }
        }
        scope.launch {
            val saved = withContext(worker) { store.load() } ?: return@launch
            if (_state.value.photo != null || _state.value.openingPhoto) return@launch // they were quicker
            show(saved)
            saved.choices?.let { c ->
                _state.update {
                    it.copy(
                        styleId = c.styleId?.takeUnless { id -> id == StylePhoto.ID && saved.stylePhoto == null }, premium = saved.run?.takeUnless { r -> r.fromQuickEdit || r.request.kind == JobRequest.ERASE }?.request?.premium ?: c.premium,
                        approach = Approach.entries.find { a -> a.id == c.furnishedOption },
                        paletteId = c.palette?.id ?: Palettes.STYLE_ID, customHexes = c.palette?.colors.orEmpty(),
                        items = c.items.toSet(),
                    )
                }
            }
            // A room or a name that didn't reach the account last time.
            if (session.value != null && (saved.roomBehind || saved.nameUnsaved)) scope.launch { try { withContext(this@RedesignModel.worker) { syncRoom() }?.let(::show) } catch (_: ApiException) { } }
            val run = saved.run ?: return@launch
            lastRun = run
            // The app was closed while this was being made.
            if (run.open) {
                val words = run.request.instruction.orEmpty()
                _state.update {
                    when {
                        // Not their words.
                        run.note != null -> it
                        run.isQuickEdit -> it.copy(quickEdit = words, quickEditPremium = run.request.premium)
                        // Its words were about the area, not the room.
                        run.request.kind == JobRequest.LIGHTING -> it
                        run.request.isArea -> it.copy(quickEditPremium = run.fromQuickEdit && run.request.premium)
                        else -> it.copy(change = words)
                    }
                }
                follow(run)
            }
        }
    }

    private fun show(saved: StoredRedesign) {
        _state.update { it.with(saved) }
        val unread = saved.versions.filter { !it.meta.hd && it.meta.drawnAt == null && store.imagePath(it) !in large }
        if (unread.isNotEmpty()) scope.launch {
            val read = withContext(worker) { unread.associate { store.imagePath(it) to Versions.isHd(false, store.image(it.id)?.let(images::size)) } }
            large += read
            _state.update { s -> s.copy(hd = s.hd + s.versions.filter { read[it.path] == true }.map { it.id }) }
        }
    }

    private fun RedesignState.with(saved: StoredRedesign) = copy(
        photo = Picture(saved.originalId, "Original", store.imagePath(saved.originalId), fengShui = saved.photoReport),
        hd = saved.versions.filter { it.meta.hd || (it.meta.drawnAt == null && large[store.imagePath(it)] == true) }.map { it.id }.toSet(),
        roomEmpty = saved.isRoomEmpty,
        stylePhoto = saved.stylePhoto?.let { store.imagePath(it.id) }, stylePhotoId = saved.stylePhoto?.id, stylePhotoColors = saved.stylePhoto?.colors.orEmpty(),
        versions = saved.versions.map { v ->
            val base = v.meta.baseId
            Picture(
                v.id, "Version ${v.number}", store.imagePath(v),
                canRetake = v.meta.made != null && (!v.meta.made.isArea || v.meta.maskId != null) && (v.meta.made.styleId != StylePhoto.ID || v.meta.stylePhotoId != null) && (base == saved.originalId || saved.versions.any { o -> o.id == base }),
                saved = v.meta.savedDesignId != null, fromLibrary = v.meta.fromLibrary,
                metadata = v.meta.metadata, pieces = v.meta.pieces, fengShui = v.meta.fengShui,
                roomChanges = v.meta.roomCheck?.takeUnless { it.kept }?.changes.orEmpty(),
            )
        },
        roomId = saved.roomId, name = saved.name, suggestedName = suggestion(saved).name,
    )

    // ── The photo ───────────────────────────────────────────────────────────

    /** The picker or the camera is getting its picture ready. */
    fun openingPhoto() { if (!_state.value.generating) _state.update { it.copy(openingPhoto = true, error = null) } }

    /** Nothing was picked, or it couldn't be read. */
    fun photoFailed() = _state.update { it.copy(openingPhoto = false, error = UNREADABLE) }

    /** Another photo is another room: the last one's versions go. The apps ask first. */
    fun choosePhoto(bytes: ByteArray) {
        if (_state.value.run { generating || openingRoom || saving || arranging }) return
        openingPhoto()
        scope.launch {
            var opened = false
            val saved = withContext(worker) {
                val photo = images.toRoomPhoto(bytes, Catalog.ROOM_PHOTO_MAX_EDGE) ?: return@withContext null
                opened = true
                val empty = images.pixels(photo, EmptyRoom.SAMPLE_WIDTH)?.let(EmptyRoom::isEmpty) ?: false
                store.start(photo, empty)
            }
            if (saved == null) return@launch _state.update { it.copy(openingPhoto = false, error = if (opened) NO_SPACE else UNREADABLE) }
            lastRun = null
            unsavedId = null
            upscaling?.cancel()
            _state.update { RedesignState(step = RedesignStep.OPTIONS, signedIn = it.signedIn, premium = it.premium, roomsEnabled = it.roomsEnabled) }
            show(saved)
        }
    }

    // ── Choices ─────────────────────────────────────────────────────────────

    /** Picking the chosen style again clears it: the room keeps its own. */
    fun pickStyle(id: String) = _state.update { if (id == StylePhoto.ID && it.stylePhoto == null) it else it.copy(styleId = if (it.styleId == id) null else id) }

    /** The picker is getting the photo whose look to match. */
    fun openingStylePhoto() = _state.update { it.copy(openingStylePhoto = true, stylePhotoProblem = null) }
    fun stylePhotoFailed() = _state.update { it.copy(openingStylePhoto = false, stylePhotoProblem = STYLE_UNREADABLE) }

    /** A photo of a room they like: it becomes the style. */
    fun chooseStylePhoto(bytes: ByteArray) {
        val room = _state.value.photo?.id ?: return
        openingStylePhoto()
        scope.launch {
            var opened = false
            val saved = withContext(worker) {
                val photo = images.toRoomPhoto(bytes, Catalog.STYLE_PHOTO_MAX_EDGE) ?: return@withContext null
                opened = true
                store.keepStylePhoto(room, photo, images.pixels(photo, PixelSize(StylePhoto.SAMPLE, StylePhoto.SAMPLE))?.let { StylePhoto.colors(it) }.orEmpty())
            }
            // Another room took this one's place meanwhile.
            if (_state.value.photo?.id != room) return@launch
            if (saved != null) show(saved)
            _state.update { if (saved != null) it.copy(openingStylePhoto = false, styleId = StylePhoto.ID) else it.copy(openingStylePhoto = false, stylePhotoProblem = if (opened) NO_SPACE else STYLE_UNREADABLE) }
        }
    }
    fun pickApproach(approach: Approach) = _state.update { it.copy(approach = approach, error = null, items = if (approach == Approach.REARRANGE) emptySet() else it.items) }

    fun pickPalette(id: String) = _state.update {
        it.copy(paletteId = id, customHexes = if (id == Palettes.CUSTOM_ID) it.customHexes.ifEmpty { listOf(Palettes.nextCustomColor()) } else it.customHexes)
    }
    fun addColor() = _state.update { if (it.canAddColor) it.copy(customHexes = it.customHexes + Palettes.nextCustomColor(it.customHexes)) else it }
    fun setColor(index: Int, hex: String) {
        val color = Palettes.normaliseHex(hex) ?: return
        _state.update { it.copy(customHexes = it.customHexes.mapIndexed { i, old -> if (i == index) color else old }) }
    }
    /** The last one stays. */
    fun removeColor(index: Int) = _state.update { if (it.customHexes.size < 2) it else it.copy(customHexes = it.customHexes.filterIndexed { i, _ -> i != index }) }

    fun toggleItem(id: String) = _state.update { it.copy(items = if (id in it.items) it.items - id else it.items + id) }
    fun setPremium(on: Boolean) = _state.update { it.copy(premium = on) }

    // ── Getting around ──────────────────────────────────────────────────────

    /** "Continue your last design". */
    fun resume() = _state.update { it.copy(step = if (it.versions.isEmpty() && !it.generating) RedesignStep.OPTIONS else RedesignStep.RESULT, error = null, canRetry = false, canTryBackup = false) }
    fun showOptions() = _state.update { it.copy(step = RedesignStep.OPTIONS, error = null, canRetry = false, canTryBackup = false) }
    fun showResult() = _state.update { if (it.versions.isEmpty() && !it.generating) it else it.copy(step = RedesignStep.RESULT) }

    /** @return false on the first screen, where Back leaves the app */
    fun back(): Boolean {
        when (_state.value.step) {
            RedesignStep.HOME -> return false
            RedesignStep.OPTIONS -> _state.update { it.copy(step = RedesignStep.HOME, error = null) }
            RedesignStep.QUICK_EDIT, RedesignStep.RESULT -> showOptions()
        }
        return true
    }

    fun showVersion(id: String) = _state.update { it.copy(shownId = id) }
    fun showLatest() = _state.update { it.copy(shownId = null) }
    fun compareWith(id: String) = _state.update { it.copy(compareId = id.takeIf { id != _state.value.photo?.id }) }

    // ── Generating ──────────────────────────────────────────────────────────

    fun generate() {
        val s = _state.value
        if (s.photo == null || s.generating) return
        if (!s.signedIn) return _state.update { it.copy(error = "Sign in to make a design.") }
        if (!s.roomEmpty && s.approach == null) return _state.update { it.copy(error = "Choose what to do with the furniture first.") }
        val request = JobRequest(
            clientKey = newKey(), photo = "",
            roomType = if (s.roomEmpty) "empty" else "furnished",
            furnishedOption = if (s.roomEmpty) null else s.approach?.id,
            photoEmpty = s.roomEmpty, styleId = s.styleId, premium = s.premium,
            palette = if (s.paletteId == Palettes.STYLE_ID) null else PaletteChoice(s.paletteId, if (s.picksColors) s.customHexes else emptyList()),
            items = if (s.showsItems) Catalog.roomItems.map { it.id }.filter { it in s.items } else emptyList(),
        )
        follow(StoredRun(request, stylePhotoId = s.stylePhotoId.takeIf { s.matchesPhoto }), choices = request)
    }

    // ── Quick Edit ──────────────────────────────────────────────────────────

    /** "Quick Edit" under the photo: one change to it, with no style or furniture to choose. */
    fun openQuickEdit() = _state.update {
        if (it.photo == null || it.generating) it
        else it.copy(step = RedesignStep.QUICK_EDIT, quickEditPremium = false, error = null, canRetry = false, canTryBackup = false)
    }
    fun setQuickEdit(text: String) = _state.update { it.copy(quickEdit = text.take(MAX_CHANGE)) }
    fun setQuickEditPremium(on: Boolean) = _state.update { it.copy(quickEditPremium = on) }

    /** A new version straight from the photo. */
    fun applyQuickEdit() {
        val s = _state.value
        if (s.photo == null || !s.canApplyQuickEdit) return
        if (!s.signedIn) return _state.update { it.copy(error = "Sign in to make a design.") }
        if (s.retriesQuickEdit) return retry()
        follow(StoredRun(JobRequest(newKey(), photo = "", kind = JobRequest.EDIT, instruction = s.quickEdit.trim(), premium = s.quickEditPremium)))
    }

    fun setChange(text: String) = _state.update { it.copy(change = text.take(MAX_CHANGE)) }

    /** [RedesignState.next], from the picture on show. */
    fun makeNext() {
        val s = _state.value
        val shown = s.shown
        if (shown == null || s.generating) return
        if (!s.signedIn) return _state.update { it.copy(error = "Sign in to make a design.") }
        when (s.next) {
            NextStep.CHANGE -> follow(StoredRun(JobRequest(newKey(), photo = "", kind = JobRequest.EDIT, instruction = s.change.trim(), premium = s.premium), baseId = shown.id))
            // What made it, from where it started: a sibling, not an edit of an edit.
            NextStep.TAKE -> takeAgain(shown)
            // Only the options screen can say what to do with the furniture.
            NextStep.NEW -> { if (!s.roomEmpty && s.approach == null) showOptions(); generate() }
        }
    }

    private fun takeAgain(shown: Picture, keep: List<RoomChange>? = null) {
        scope.launch {
            val meta = withContext(worker) { store.load() }?.versions?.find { it.id == shown.id }?.meta
            meta?.made?.let { again(StoredRun(it.copy(keepChanges = keep), baseId = meta.baseId, maskId = meta.maskId, stylePhotoId = meta.stylePhotoId)) }
        }
    }

    /** "Room changed", "Try again": another take, told what to leave as it was. */
    fun redoRoom() {
        val s = _state.value
        val shown = s.shown
        if (shown == null || !s.canRedoRoom || s.busy) return
        if (!s.signedIn) return _state.update { it.copy(error = "Sign in to make a design.") }
        takeAgain(shown, shown.roomChanges)
    }

    /** "Room changed", "Keep it": nothing more is said about this version. */
    fun keepRoom() {
        val shown = _state.value.shown ?: return
        scope.launch { answer(shown.id) { it?.copy(kept = true) } }
    }

    internal suspend fun keepAnswer(id: String, found: RoomAnswer) = answer(id) { it ?: found }

    /** Only on the phone, so the room on the account isn't behind for it. */
    private suspend fun answer(id: String, change: (RoomAnswer?) -> RoomAnswer?) = changed { r ->
        r.copy(versions = r.versions.map { if (it.id == id) it.copy(meta = it.meta.copy(roomCheck = change(it.meta.roomCheck))) else it })
    }

    /** The same request as a new run, on the model chosen now. */
    private fun again(run: StoredRun) {
        val premium = run.request.kind != JobRequest.ERASE && _state.value.run { if (run.fromQuickEdit) quickEditPremium else premium }
        follow(StoredRun(run.request.copy(clientKey = newKey(), premium = premium, backup = run.request.backup && !premium), baseId = run.baseId, maskId = run.maskId, note = run.note, stylePhotoId = run.stylePhotoId))
    }

    /** After a failure: the same run if it may still be going, otherwise a new one just like it. */
    fun retry() {
        if (_state.value.generating) return
        scope.launch {
            val run = withContext(worker) { store.load()?.run }
            if (run?.open == true) follow(run) else lastRun?.let(::again)
        }
    }

    fun tryBackup() { lastRun?.let { follow(StoredRun(it.request.copy(clientKey = newKey(), premium = false, backup = true), baseId = it.baseId)) } }

    /** "See it in another light": a new version of the picture on show. @param preset a key of Catalog.lightingPresets */
    fun relight(preset: String) {
        val s = _state.value
        val shown = s.shown
        if (shown == null || s.busy) return
        if (!s.signedIn) return _state.update { it.copy(error = "Sign in to make a design.") }
        follow(StoredRun(JobRequest(newKey(), photo = "", kind = JobRequest.LIGHTING, preset = preset, premium = s.premium), baseId = shown.id))
    }

    // ── Upscale ─────────────────────────────────────────────────────────────

    /** The version on show at twice the size, in place: the same version, sharper. It costs nothing. */
    fun upscale() {
        val s = _state.value
        val shown = s.shown
        if (shown == null || !s.canUpscale) return
        if (!s.signedIn) return problem("Sign in to upscale a design.")
        clearProblem()
        _state.update { it.copy(upscalingId = shown.id, notice = null) }
        upscaling = scope.launch {
            try {
                val saved = withContext(worker) {
                    val meta = store.load()?.versions?.find { it.id == shown.id }?.meta ?: throw full()
                    val picture = store.image(shown.id) ?: throw full()
                    val job = api.awaitJob(send(JobRequest(newKey(), photo = "", kind = JobRequest.UPSCALE), smaller(picture, meta.drawnAt), meta.onServer, null))
                    val sharp = job.imageUrl?.takeIf { job.status == "succeeded" }?.let { api.download(it) }
                    if (sharp == null || images.size(sharp) == null) throw ApiException(422, "FAILED", "")
                    store.replace(shown.id, sharp) { it.copy(hd = true, hdJobId = job.id, drawnAt = null) } ?: throw full()
                }
                show(saved)
                _state.update { it.copy(notice = "${shown.label} is in HD now. Save keeps it at full size.") }
            } catch (e: ApiException) {
                problem(if (e.status == 429) "Too many requests just now. Try again in a few minutes." else if (e.code in PLAIN || e.status == 401) e.message else "That version couldn’t be upscaled. Try again.")
            } finally {
                _state.update { if (it.upscalingId == shown.id) it.copy(upscalingId = null) else it }
            }
        }
    }

    /** What there is to sharpen: no larger than it was drawn, and about two million pixels at most, all the upscaler takes. */
    private fun smaller(picture: ByteArray, drawnAt: Int?): ByteArray {
        val size = images.size(picture) ?: return picture
        val edge = maxOf(size.width, size.height)
        val most = (edge * minOf(1.0, sqrt(UPSCALE_PIXELS / (size.width.toDouble() * size.height)))).toInt()
        val to = minOf(most, drawnAt ?: edge)
        return if (to >= edge) picture else images.toRoomPhoto(picture, to) ?: picture
    }

    // ── Moved furniture ─────────────────────────────────────────────────────

    /** While it's true nothing else may take this room's place. */
    internal fun arranging(on: Boolean) = _state.update { it.copy(arranging = on) }

    /**
     * Versions with the furniture moved, the last one to show.
     * @return their pictures, or null when they couldn't be kept
     */
    internal suspend fun addArranged(baseId: String, pictures: List<ByteArray>, prompt: String, notice: (List<Picture>) -> String?): List<Picture>? {
        val saved = withContext(worker) {
            val room = store.load()?.takeIf { r -> r.originalId == baseId || r.versions.any { it.id == baseId } } ?: return@withContext null
            // The same room, style and pieces, in other places.
            val base = room.versions.find { it.id == baseId }?.meta
            val kept = base?.metadata ?: buildJsonObject { put("roomType", if (room.isRoomEmpty) "empty" else "furnished") }
            pictures.fold(room as StoredRedesign?) { ok, picture -> ok?.let { store.addVersion(picture, VersionMeta(prompt = prompt, model = "rearrange", sourceType = "quick-edit", baseId = baseId, metadata = kept, drawnAt = base?.drawnAt, stylePhotoId = base?.stylePhotoId)) } }
        } ?: return null
        show(saved)
        val added = _state.value.versions.takeLast(pictures.size)
        _state.update { it.copy(step = RedesignStep.RESULT, shownId = null, compareId = null, error = null, canRetry = false, canTryBackup = false, notice = notice(added)) }
        return added
    }

    /** A premium token may have gone. */
    internal fun spent() = onSpent()

    // ── One area ────────────────────────────────────────────────────────────

    /** @param baseId null: the photo, from the Quick Edit screen */
    internal fun makeArea(request: JobRequest, baseId: String?, area: Mask, note: RunNote? = null) = follow(StoredRun(request, baseId = baseId, maskId = store.newId(), note = note), area = area)

    /** One thing in a picture, by the box around it: it goes the way of "Edit one thing". */
    internal fun changeBox(request: JobRequest, baseId: String, piece: Piece, note: RunNote? = null) {
        scope.launch {
            val bytes = bytes(baseId)
            val area = withContext(worker) {
                heavy {
                    val size = bytes?.let(images::size)?.let(AreaRuns::workSize) ?: return@heavy null
                    val aspect = size.width.toDouble() / size.height
                    Mask(size.width, size.height).also { m -> Shop.strokes(Shop.editBox(piece, aspect), aspect).forEach(m::draw) }
                }
            } ?: return@launch problem(AreaRuns.unreadable().message)
            makeArea(request, baseId, area, note)
        }
    }

    /** What a feng shui report suggests, on the whole picture. */
    internal fun makeSuggested(request: JobRequest, baseId: String, note: RunNote) = follow(StoredRun(request, baseId = baseId, note = note))

    /** Painted on the phone, so there was no job. @return false when it couldn't be kept */
    internal suspend fun addPainted(baseId: String, picture: ByteArray, hex: String, name: String, what: String): Boolean {
        val saved = withContext(worker) {
            val room = store.load() ?: return@withContext null
            val base = room.versions.find { it.id == baseId }?.meta
            val kept = base?.metadata ?: buildJsonObject { put("roomType", if (room.isRoomEmpty) "empty" else "furnished") }
            val before = (kept["paints"] as? JsonArray).orEmpty().filter { !LibraryText.string(it as? JsonObject, "hex").equals(hex, ignoreCase = true) }
            store.addVersion(picture, VersionMeta(
                prompt = "Paint ${what.ifEmpty { "the selected area" }} $name${if (name == hex) "" else " ($hex)"}", model = "paint", sourceType = "quick-edit", baseId = baseId, /* Paint moves nothing. */ pieces = base?.pieces, drawnAt = base?.drawnAt, stylePhotoId = base?.stylePhotoId,
                metadata = JsonObject(kept + ("paints" to JsonArray((before + buildJsonObject { put("hex", hex); put("name", name) }).takeLast(MAX_PAINTS)))),
            ))
        }
        if (saved == null) { problem(NO_SPACE); return false }
        show(saved)
        _state.update { it.copy(step = RedesignStep.RESULT, shownId = null, compareId = null, error = null, canRetry = false, canTryBackup = false, notice = null) }
        return true
    }

    internal suspend fun bytes(id: String) = withContext(worker) { store.image(id) }
    internal fun problem(text: String) = _state.update { it.copy(error = text, canRetry = false, canTryBackup = false) }
    internal fun clearProblem() = _state.update { if (it.generating) it else it.copy(error = null, canRetry = false, canTryBackup = false) }

    private fun follow(run: StoredRun, choices: JobRequest? = null, area: Mask? = null) {
        if (_state.value.run { generating || openingRoom || arranging }) return
        lastRun = run
        val edit = run.request.isEdit
        val typed = run.request.kind == JobRequest.EDIT && run.note == null
        val fengShui = run.request.kind == JobRequest.FENG_SHUI
        var notice: String? = null
        var toCheck: PictureJob? = null
        val style = Catalog.styles.find { it.id == run.request.styleId }?.name
        _state.update {
            it.copy(
                step = RedesignStep.RESULT, generating = true,
                makingTitle = if (run.request.kind == JobRequest.ERASE) "Removing it…" else if (run.request.kind == JobRequest.LIGHTING) "Changing the light…" else if (fengShui) "Applying feng shui to your room…" else if (edit) "Making your change…" else if (style != null) "Making your $style room…" else "Making your design…",
                makingFrom = it.versions.find { v -> v.id == run.baseId } ?: it.photo,
                error = null, canRetry = false, canTryBackup = false, notice = null,
            )
        }
        if (run.request.isArea) onArea(AreaRun.STARTED)
        running = scope.launch {
            var made = false
            var out = false
            try {
                val saved = withContext(worker) { make(run, choices, area, { notice = it }) { if (it.structureCheck) toCheck = it } }
                made = true
                show(saved)
                toCheck?.let { onMade(saved.versions.last().id, run.baseId ?: saved.originalId, it.prompt) }
                run.note?.suggestionId?.let { id -> scope.launch { changeReport(run.baseId!!) { it?.applied(id) } } }
                _state.update { it.copy(shownId = null, compareId = null, notice = notice ?: run.note?.said, change = if (typed && !run.isQuickEdit) "" else it.change, quickEdit = if (run.isQuickEdit) "" else it.quickEdit) }
            } catch (e: ApiException) {
                // No answer, or a server in trouble: the picture may still be on its way.
                val unsure = e.isOffline || e.status == 401 || e.status!! >= 500
                if (!unsure) withContext(worker) { store.setRun(run.copy(open = false)) }
                out = e.status == 402
                _state.update {
                    val modelFailed = e.code == "MODEL_FAILED"
                    it.copy(
                        // Back to the words, to change them.
                        step = if (run.isQuickEdit && it.step == RedesignStep.RESULT) RedesignStep.QUICK_EDIT else it.step,
                        error = if (e.status == 402) NO_TOKENS else if (modelFailed && run.request.kind == JobRequest.ERASE) ERASE_FAILED else if (modelFailed && run.request.kind == JobRequest.LIGHTING) LIGHT_FAILED else if (modelFailed && run.note != null) SUGGESTION_FAILED else if (modelFailed && edit) CHANGE_FAILED else e.message,
                        canRetry = e.status !in REFUSED && e.code !in FINAL, failedChange = (if (run.isQuickEdit) it.quickEdit else it.change).trim(),
                        // It stages rooms; it can't follow an instruction, or see a second photo.
                        canTryBackup = modelFailed && !edit && run.request.styleId != StylePhoto.ID && !run.request.backup && !run.request.premium,
                    )
                }
            } finally {
                _state.update { it.copy(generating = false, makingFrom = null) }
                if (run.request.isArea) {
                    // Back to the selection, if this is still where they are.
                    val back = !made && _state.value.step == RedesignStep.RESULT
                    onArea(if (back) AreaRun.FAILED else AreaRun.OVER)
                    if (areaIsOpen() && run.fromQuickEdit) _state.update { it.copy(step = RedesignStep.QUICK_EDIT) }
                }
            }
            if (run.request.premium) onSpent()
            if (out) onOut()
        }
    }

    /**
     * Kept on the phone before anything is sent. The server takes one
     * clientKey once, so going on with a kept run never makes, or charges
     * for, a second picture.
     */
    private suspend fun make(run: StoredRun, choices: JobRequest?, drawn: Mask?, onNotice: (String?) -> Unit, onJob: (PictureJob) -> Unit): StoredRedesign {
        val room = (if (drawn != null) store.setRun(run, drawn.encoded()) else store.setRun(run, choices)) ?: throw full()
        val area = if (run.request.isArea) drawn ?: run.maskId?.let { store.image(it) }?.let(Mask::decoded) ?: throw full() else null
        val baseId = run.baseId ?: room.originalId
        val base = store.image(baseId) ?: throw full()
        // The mask is the size of the sharp picture, and the server's copy isn't.
        val onServer = room.versions.find { it.id == baseId }?.meta?.takeUnless { area != null && it.hd }?.onServer
        // An edit keeps the look of what it changed.
        val stylePhotoId = run.stylePhotoId ?: room.versions.find { it.id == baseId }?.meta?.stylePhotoId?.takeIf { run.request.isEdit }
        val style = if (run.request.styleId == StylePhoto.ID) stylePhotoId?.let(store::image) ?: throw ApiException(422, "NO_STYLE_PHOTO", "Choose your photo again under Style to match its look.") else null
        val jobId = run.jobId ?: send(run.request, base, onServer, area, style).also { store.setRun(run.copy(jobId = it)) }
        val job = api.awaitJob(jobId)
        val url = job.imageUrl
        if (job.status != "succeeded" || url == null) throw ApiException(422, job.error?.code ?: "FAILED", job.error?.message ?: "That didn’t work. Please try again.")
        onJob(job)
        val result = api.download(url)
        val model = LibraryText.modelId(job.model)
        // Another take of this one begins with nothing to put back.
        val request = run.request.copy(keepChanges = null)
        if (area != null) {
            val made = areas.finish(run.request, base, result, area)
            onNotice(made.notice)
            return store.addVersion(made.picture, VersionMeta(prompt = job.prompt, model = model, sourceType = job.sourceType, jobId = job.id, baseId = baseId, made = request, metadata = metadata(room, run, job.metadata), maskId = run.maskId, stylePhotoId = stylePhotoId, drawnAt = room.versions.find { it.id == baseId }?.meta?.drawnAt)) ?: throw full()
        }
        val size = images.size(result) ?: throw ApiException(null, "BAD_PICTURE", "The picture didn’t arrive whole. Please try again.")
        val plan = images.size(base)?.let { ResultShape.plan(size, AreaRuns.workSize(it)) }
        val framed = plan?.let { images.reshape(result, it) } ?: result
        return store.addVersion(framed, VersionMeta(prompt = job.prompt, model = model, sourceType = job.sourceType, jobId = job.id, baseId = baseId, made = request.takeUnless { it.kind == JobRequest.FENG_SHUI }, whole = plan == null, stylePhotoId = stylePhotoId, drawnAt = plan?.run { maxOf(cropWidth, cropHeight).takeIf { it < maxOf(width, height) } }, metadata = metadata(room, run, job.metadata))) ?: throw full()
    }

    /** @param onServer the server's own copy of [picture], if it has one: nothing to upload */
    private suspend fun send(request: JobRequest, picture: ByteArray, onServer: String?, area: Mask?, style: ByteArray? = null): String {
        if (!config().jobsEnabled) throw ApiException(409, "JOBS_OFF", "Making designs in the app isn’t switched on yet. Please use decorait.app for now.")
        if (area != null) return areas.start(request, picture, onServer, area)
        return api.withPicture(onServer, { fitting(picture) }) { ref ->
            val made = request.copy(photo = ref)
            if (style == null) api.startJob(made).id else api.withPicture(null, { style }) { api.startJob(made.copy(reference = it)).id }
        }
    }

    private val VersionMeta.onServer get() = if (whole) jobId?.let { "job:$it" } else null

    /** The server takes nothing larger, and an upscaled version from the web can be. */
    private fun fitting(picture: ByteArray): ByteArray {
        val size = images.size(picture) ?: return picture
        return if (maxOf(size.width, size.height) <= Catalog.ROOM_PHOTO_MAX_EDGE) picture else images.toRoomPhoto(picture, Catalog.ROOM_PHOTO_MAX_EDGE) ?: picture
    }

    /** All of an HD picture, as a JPEG: the server's PNG can be more than it takes back. */
    private fun sent(picture: ByteArray): ByteArray = images.size(picture)?.let { images.reshape(picture, ShapePlan(0, 0, it.width, it.height, it.width, it.height)) } ?: picture

    // ── Saving to the account ───────────────────────────────────────────────

    /** "Save to my designs": the version on show goes to the library, and so to its room. Nothing else is sent. */
    fun save() { _state.value.run { if (canSave) shown?.let { saving(it.id) } } }

    /** "Try again" beside what wasn't saved. */
    fun retrySave() { if (!_state.value.saving) saving(unsavedId) }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    /** @param versionId null: only the room is behind */
    private fun saving(versionId: String?) {
        if (!_state.value.signedIn) return _state.update { it.copy(saveProblem = "Sign in to save your designs.") }
        unsavedId = versionId
        _state.update { it.copy(saving = true, saveProblem = null, notice = null) }
        savingJob = scope.launch {
            try {
                versionId?.let { id -> withContext(worker) { saveDesign(id) }?.let(::show) }
                unsavedId = null
                withContext(worker) { syncRoom() }?.let(::show)
                if (versionId != null) _state.update { s -> s.copy(notice = if (s.roomId != null) "Saved as “${s.name}”" else "Saved to your designs.") }
            } catch (e: ApiException) {
                _state.update {
                    when {
                        // The design is kept; only the room had no place.
                        e.code == "ROOM_LIMIT" -> it.copy(notice = "Saved to your designs. ${e.message}")
                        unsavedId == null -> it.copy(saveProblem = "Your designs are saved, but their room isn’t up to date yet.")
                        e.code == "not_saved" -> it.copy(saveProblem = "This design wasn’t kept. Your library may be over its limit: delete some designs, then try again.")
                        e.status == 429 || e.code == "NO_SPACE" -> it.copy(saveProblem = e.message)
                        else -> it.copy(saveProblem = "This design wasn’t saved. Check your connection and try again.")
                    }
                }
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    private suspend fun saveDesign(id: String): StoredRedesign? {
        val room = store.load() ?: return null
        val meta = room.versions.find { it.id == id }?.meta ?: return null
        if (meta.savedDesignId != null) return room
        val picture = { store.image(id)?.let { if (meta.hd) sent(it) else fitting(it) } ?: throw full() }
        val designId = api.withPicture(if (meta.hd) meta.hdJobId?.let { "job:$it" } else meta.onServer, picture) { ref ->
            api.saveDesign(ref, meta.prompt, meta.model, meta.sourceType, meta.metadata ?: JsonObject(emptyMap()))
        }
        return store.update(room.originalId) { r -> r.copy(roomBehind = true, versions = r.versions.map { if (it.id == id) it.copy(meta = it.meta.copy(savedDesignId = designId)) else it }) }
    }

    /**
     * Bring the room on the account up to date: made with the first version
     * saved, added to after that. Only what it lacks is sent, so what the web
     * app keeps with a version (shop pieces, feng shui) stays.
     */
    private suspend fun syncRoom(): StoredRedesign? = roomLock.withLock {
        if (!config().roomsEnabled) return null
        repeat(4) { // made, named again, deleted meanwhile: it settles long before
            val room = store.load() ?: return null
            val saved = room.versions.filter { it.meta.savedDesignId != null }
            val news = saved.filter { !it.meta.inRoom }
            val id = room.roomId
            fun StoredRedesign.withThem() = copy(roomBehind = false, versions = versions.map { v -> if (saved.any { it.id == v.id && it.meta.pieces == v.meta.pieces && it.meta.fengShui == v.meta.fengShui }) v.copy(meta = v.meta.copy(inRoom = true)) else v })
            if (id == null) {
                // A design from the library that's only been looked at isn't a room.
                if (saved.all { it.meta.fromLibrary }) return room
                val idea = suggestion(room)
                val made = api.withPicture(null, { fitting(store.image(room.originalId) ?: throw full()) }) { ref ->
                    api.createRoom(room.name ?: idea.name, ref, saved.map { it.forRoom(room) })
                }
                store.update(room.originalId) { now ->
                    // Named again while the room was being made: that name goes next.
                    val renamed = now.name != room.name
                    now.withThem().copy(roomId = made.id, name = if (renamed) now.name else made.name, nameUnsaved = renamed, namedByDay = room.name == null && !renamed && !idea.guessed)
                } ?: return null
                return@repeat
            }
            val better = if (room.namedByDay && !room.nameUnsaved) suggestion(room).takeIf { it.guessed }?.name else null
            if (news.isEmpty() && !room.nameUnsaved && better == null) return room
            try {
                val kept = api.updateRoom(id, better ?: room.name.takeIf { room.nameUnsaved }, news.map { it.forRoom(room) }, suggested = better != null)
                store.update(room.originalId) { now ->
                    val names = better != null && now.namedByDay
                    now.withThem().copy(nameUnsaved = now.nameUnsaved && now.name != room.name, name = if (names) kept?.name ?: better else now.name, namedByDay = now.namedByDay && !names)
                } ?: return null
            } catch (e: ApiException) {
                if (e.status != 404) throw e
                // Deleted since, perhaps on another device: a new one.
                store.update(room.originalId) { it.withoutRoom() } ?: return null
            }
        }
        store.load()
    }

    private fun StoredRedesign.withoutRoom() = copy(roomId = null, nameUnsaved = false, namedByDay = false, roomBehind = false, versions = versions.map { it.copy(meta = it.meta.copy(inRoom = false)) })

    /** What the room's pieces say it is, or else the day. */
    private fun suggestion(room: StoredRedesign) =
        RoomNames.suggest(room.versions.firstNotNullOfOrNull { it.meta.pieces?.ifEmpty { null } }.orEmpty().map { "${it.type} ${it.description}" }, words.today())

    /** What's in a version, for its list and its room. */
    internal suspend fun keepPieces(id: String, pieces: List<Piece>) = keep(id) { it.copy(pieces = pieces) }

    /** The feng shui report on a version or the photo. */
    internal suspend fun keepReport(id: String, report: FengShuiReport) = changeReport(id) { report }

    private suspend fun changeReport(id: String, change: (FengShuiReport?) -> FengShuiReport?) {
        val room = withContext(worker) { store.load()?.takeIf { it.originalId == id }?.let { r -> store.update(id) { it.copy(photoReport = change(r.photoReport)) } } }
        if (room != null) show(room) else keep(id) { it.copy(fengShui = change(it.fengShui)) }
    }

    private suspend fun keep(id: String, change: (VersionMeta) -> VersionMeta) {
        val room = withContext(worker) {
            val room = store.load()?.takeIf { r -> r.versions.any { it.id == id } } ?: return@withContext null
            store.update(room.originalId) { r ->
                val inRoom = r.roomId != null && r.versions.any { it.id == id && it.meta.savedDesignId != null }
                r.copy(roomBehind = r.roomBehind || inRoom, versions = r.versions.map { if (it.id == id) it.copy(meta = change(it.meta).copy(inRoom = false)) else it })
            }
        } ?: return
        show(room)
        // No harm if it doesn't get there: it goes with the next save.
        if (room.roomId != null && room.roomBehind) try { withContext(worker) { syncRoom() }?.let(::show) } catch (_: ApiException) { }
    }

    /** Type a new name over the heading. */
    fun rename(text: String) {
        val name = RoomNames.tidy(text)
        if (name.isEmpty() || name == _state.value.roomName || _state.value.photo == null) return
        _state.update { it.copy(name = name, notice = null) }
        scope.launch {
            try {
                val room = withContext(worker) { store.load()?.let { r -> store.update(r.originalId) { it.copy(name = name, nameUnsaved = it.roomId != null, namedByDay = false) } } }
                if (room?.nameUnsaved == true) withContext(worker) { syncRoom() }
            } catch (_: ApiException) {
                _state.update { it.copy(saveProblem = "The new name wasn’t saved. Try again in a moment.") }
            }
        }
    }

    /** What the library shows and the web app reads: style, colors, items. A change keeps those of the version it changed. */
    private fun metadata(room: StoredRedesign, run: StoredRun, made: JsonObject?): JsonObject {
        val kept = if (run.request.isEdit) room.versions.find { it.id == run.baseId }?.meta?.metadata.orEmpty() else emptyMap()
        return buildJsonObject {
            put("roomType", if (room.isRoomEmpty) "empty" else "furnished")
            kept.forEach { (k, v) -> put(k, v) }
            made?.forEach { (k, v) -> put(k, v) }
            if (run.request.isEdit) return@buildJsonObject
            val style = Catalog.styles.find { it.id == run.request.styleId }?.name
            put("styleName", if (run.request.styleId == StylePhoto.ID) Catalog.STYLE_PHOTO_NAME else style)
            Palettes.resolve(run.request.palette?.id ?: Palettes.STYLE_ID, run.request.palette?.colors.orEmpty())?.let { p ->
                putJsonObject("palette") {
                    put("id", p.id); put("name", Palettes.summary(p))
                    putJsonArray("colors") { p.colors.forEach { c -> addJsonObject { put("name", c.name); put("hex", c.hex) } } }
                }
            }
            // A store can't search for the look of a photo.
            putJsonObject("shop") { put("style", style); putJsonArray("items") { run.request.items.forEach { add(it) } } }
        }
    }

    /**
     * A version as its room keeps it. "Another take" is kept under
     * variation.app: the web app takes a version again its own way, and leaves
     * alone one it can't.
     */
    private fun StoredVersion.forRoom(room: StoredRedesign) = RoomVersion(meta.savedDesignId!!, buildJsonObject {
        meta.account?.forEach { (k, v) -> put(k, v) }
        meta.pieces?.let { put("pieces", json.encodeToJsonElement(it)) }
        meta.fengShui?.let { put("fengShui", json.encodeToJsonElement(it)) }
        put("prompt", meta.prompt); put("model", meta.model); put("sourceType", meta.sourceType)
        put("metadata", meta.metadata ?: JsonObject(emptyMap()))
        if (meta.hd) put("hd", true)
        val base = if (meta.baseId == room.originalId) ORIGINAL else room.versions.find { it.id == meta.baseId }?.meta?.savedDesignId
        // Which area it was about is only on this phone.
        if (meta.made != null && !meta.made.isArea && base != null) putJsonObject("variation") {
            putJsonObject("app") { put("base", base); put("made", json.encodeToJsonElement(meta.made)) }
        }
    })

    // ── Opening from the library ────────────────────────────────────────────

    /** @return false when something here has to finish first */
    internal fun startOpening(): Boolean {
        if (_state.value.busy) return false
        _state.update { it.copy(openingRoom = true) }
        return true
    }

    internal fun stopOpening() = _state.update { it.copy(openingRoom = false) }

    /**
     * A room, or a design on its own ([roomId] null), in place of what's here.
     * @param versions each version's picture, its number, and what the account knows
     * @param shownId the design to show; null is the newest
     */
    internal suspend fun open(roomId: String?, name: String?, original: ByteArray, versions: List<Triple<ByteArray, Int, RoomVersion>>, shownId: String?, notice: String?) {
        val shown = versions.find { it.third.designId == shownId } ?: versions.last()
        val saved = withContext(worker) {
            if (images.size(original) == null || versions.any { images.size(it.first) == null }) throw ApiException(null, "BAD_PICTURE", "A picture didn’t arrive whole. Please try again.")
            val ids = versions.associate { it.third.designId to store.newId() }
            val roomType = (listOf(shown) + versions).firstNotNullOfOrNull { LibraryText.string(it.third.meta?.get("metadata") as? JsonObject, "roomType") }
            store.open(original, versions.map { (bytes, number, v) -> bytes to StoredVersion(ids.getValue(v.designId), meta(v, ids, alone = roomId == null), number) }) { originalId, all ->
                StoredRedesign(
                    RedesignStore.SCHEMA, 0, originalId, roomType == "empty",
                    all.map { v -> if (v.meta.baseId == ORIGINAL) v.copy(meta = v.meta.copy(baseId = originalId)) else v }, roomId, name,
                )
            } ?: throw full()
        }
        lastRun = null
        unsavedId = null
        upscaling?.cancel()
        _state.update { RedesignState(step = RedesignStep.RESULT, signedIn = it.signedIn, premium = it.premium, roomsEnabled = it.roomsEnabled, notice = notice) }
        show(saved)
        val at = versions.indexOf(shown)
        _state.update { it.copy(shownId = if (at == versions.lastIndex) null else saved.versions[at].id) }
    }

    private fun meta(v: RoomVersion, ids: Map<String, String>, alone: Boolean): VersionMeta {
        val take = (v.meta?.get("variation") as? JsonObject)?.get("app") as? JsonObject
        val base = LibraryText.string(take, "base")
        return VersionMeta(
            prompt = LibraryText.string(v.meta, "prompt"), model = LibraryText.string(v.meta, "model"), sourceType = LibraryText.string(v.meta, "sourceType"),
            savedDesignId = v.designId, hd = (v.meta?.get("hd") as? JsonPrimitive)?.booleanOrNull == true,
            baseId = if (base == ORIGINAL) ORIGINAL else ids[base],
            made = take?.get("made")?.let { try { json.decodeFromJsonElement<JobRequest>(it) } catch (_: IllegalArgumentException) { null } },
            metadata = v.meta?.get("metadata") as? JsonObject, inRoom = !alone, fromLibrary = alone,
            pieces = v.meta?.get("pieces")?.let(Shop::pieces), fengShui = FengShui.report(v.meta?.get("fengShui")), account = v.meta,
        )
    }

    /** Deleted in the library: what's on the phone stays, and can be saved again. */
    internal suspend fun roomDeleted(id: String) = changed { r -> if (r.roomId == id) r.withoutRoom() else r }
    internal suspend fun designDeleted(id: String) = changed { r ->
        r.copy(versions = r.versions.map { if (it.meta.savedDesignId == id) it.copy(meta = it.meta.copy(savedDesignId = null, inRoom = false, fromLibrary = false)) else it })
    }

    private suspend fun changed(change: (StoredRedesign) -> StoredRedesign) {
        withContext(worker) { store.load()?.let { r -> store.update(r.originalId, change) } }?.let(::show)
    }

    /** The version on show and the photo it began as, for sharing. */
    internal suspend fun pictures(): Shared? {
        val s = _state.value
        val after = (if (s.showsVersion) s.shown else s.versions.lastOrNull()) ?: return null
        return withContext(worker) { store.image(after.id)?.let { Shared(after.id, s.photo?.takeUnless { after.fromLibrary }?.let { p -> store.image(p.id) }, it, s.roomName, after.metadata, after.pieces, store.load()?.versions?.find { v -> v.id == after.id }?.meta?.stylePhotoId?.let(store::image)) } }
    }

    internal class Shared(val id: String, val before: ByteArray?, val after: ByteArray, val name: String?, val metadata: JsonObject?, val pieces: List<Piece>?, /** The photo whose look it has. */ val stylePhoto: ByteArray?)

    /** Signing out: this account's room leaves the phone. */
    internal suspend fun forget() {
        running?.cancelAndJoin()
        savingJob?.cancelAndJoin()
        upscaling?.cancelAndJoin()
        onArea(AreaRun.OVER)
        withContext(worker) { store.clear() }
        lastRun = null
        unsavedId = null
        _state.update { RedesignState(signedIn = it.signedIn, roomsEnabled = it.roomsEnabled) }
    }

    private fun full() = ApiException(null, "NO_SPACE", NO_SPACE)

    @OptIn(ExperimentalUuidApi::class)
    internal fun newKey() = Uuid.random().toHexString()

    internal companion object {
        /** In a room's record: made from the room's photo. */
        const val ORIGINAL = "original"
        const val UNREADABLE = "That photo didn’t open. Try another one."
        const val STYLE_UNREADABLE = "That photo couldn’t be opened. Try another one."
        const val NO_SPACE = "This phone is out of space. Free some up and try again."
        const val CHANGE_FAILED = "The image model couldn’t make that change. Try again, say it another way, or use Premium."
        const val ERASE_FAILED = "The eraser couldn’t take that out. Try again, or brush over all of it, edges included."
        const val LIGHT_FAILED = "The image model couldn’t change the light. Try again, or use Premium."
        const val SUGGESTION_FAILED = "The image model couldn’t make that change. Try again, or use Premium."
        const val MAX_PAINTS = 4
        const val UPSCALE_PIXELS = 2_000_000.0
        /** Their messages say what to do. */
        val PLAIN = setOf("JOBS_OFF", "NO_SPACE")
        /** The server reads no more than this. */
        const val MAX_CHANGE = 2000
        /** Asking again changes nothing until something else does. */
        val FINAL = setOf("JOBS_OFF", "DAILY_FREE_LIMIT", "NO_STYLE_PHOTO")
        val REFUSED = setOf(402, 403)
        const val NO_TOKENS = "You’re out of premium designs. Turn off Premium to make a free one."
    }
}
