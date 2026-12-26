package app.decorait.core

import app.decorait.core.area.AreaRuns
import app.decorait.core.area.Outliner
import app.decorait.core.design.FengShui
import app.decorait.core.design.FengShuiReport
import app.decorait.core.design.Piece
import app.decorait.core.image.ImageTools
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.JobRequest
import app.decorait.core.store.RunNote
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class FengShuiState(
    /** The report is on the screen, or on its way there. */
    val open: Boolean = false,
    /** What it's about: "Version 3", "Original" or "Your photo". */
    val subject: String = "",
    val loading: Boolean = false,
    val report: FengShuiReport? = null,
    val error: String? = null,
    val needsSignIn: Boolean = false,
    /** The room's photo, to show with the report before anything is made from it. */
    val photo: String? = null,
    /** Each suggestion has an Apply of its own. */
    val appliesEach: Boolean = false,
    /** The report of the picture on show in the results. */
    internal val shownScore: Int? = null,
) {
    // ── The button on the results ──
    val buttonLabel get() = if (shownScore == null) "Feng Shui Analysis" else "Feng shui $shownScore/10"
    /** For a screen reader. */
    val buttonDescription get() = if (shownScore == null) buttonLabel else "Feng shui report: $shownScore out of 10"

    private val showable get() = report?.let { FengShui.showable(it).size } ?: 0
    /** null when there's nothing to apply, or only what has an Apply of its own. */
    val applyAllLabel get() = when {
        showable == 0 || (appliesEach && showable < 2) -> null
        appliesEach -> "Apply all to my room"
        else -> "Apply feng shui to my room"
    }
}

/** A feng shui report on a picture of the room, and making what it suggests. Drawn by both apps. */
class FengShuiModel internal constructor(
    private val scope: CoroutineScope,
    private val worker: CoroutineDispatcher,
    private val api: Api,
    private val redesign: RedesignModel,
    private val outliner: Outliner,
    private val images: ImageTools,
) {
    private val _state = MutableStateFlow(FengShuiState())
    val state: StateFlow<FengShuiState> = _state.asStateFlow()
    /** What the report on the screen is about. */
    private var pictureId: String? = null
    /** Reports on their way, by picture: closing one doesn't stop it. */
    private val asking = mutableMapOf<String, Job>()

    init {
        scope.launch {
            redesign.state.collect { s ->
                val about = pictureId?.let { id -> s.pictures.find { it.id == id } }
                // Another room took this one's place.
                if (about == null) pictureId = null
                _state.update {
                    val now = it.copy(shownScore = s.shown?.fengShui?.score)
                    if (about == null) FengShuiState(shownScore = now.shownScore) else if (now.report == null) now else now.copy(report = about.fengShui ?: now.report)
                }
            }
        }
    }

    /** For the picture on show: on the results that's a version or the photo, before that the photo. */
    fun open() {
        val s = redesign.state.value
        val onResult = s.step == RedesignStep.RESULT
        val picture = (if (onResult) s.shown else s.photo) ?: return
        if (s.generating) return
        pictureId = picture.id
        _state.update {
            FengShuiState(
                open = true, subject = if (onResult) picture.label else "Your photo", photo = picture.path.takeUnless { onResult }, appliesEach = onResult,
                report = picture.fengShui, shownScore = it.shownScore,
            )
        }
        if (picture.fengShui == null) ask()
    }

    fun close() {
        pictureId = null
        _state.update { FengShuiState(shownScore = it.shownScore) }
    }

    /** Once for each picture: it's kept. Also "Try again". */
    fun ask() {
        val id = pictureId ?: return
        if (!redesign.state.value.signedIn) return _state.update { it.copy(needsSignIn = true, error = "Sign in to get a feng shui report on your room.") }
        _state.update { it.copy(loading = true, error = null, needsSignIn = false) }
        if (asking[id]?.isActive == true) return
        asking[id] = scope.launch {
            try {
                val bytes = redesign.bytes(id) ?: throw AreaRuns.unreadable()
                val size = withContext(worker) { images.size(bytes) } ?: throw AreaRuns.unreadable()
                // The small picture the outlines and the shopping list are made from too, so it's sent once.
                val small = outliner.small(bytes, size)
                val report = api.withPicture(null, { small }) { api.fengShui(it) } ?: throw ApiException(502, null, "Could not read this room. Try again, or try another photo.")
                if (pictureId == id) _state.update { it.copy(loading = false, report = report) }
                redesign.keepReport(id, report)
            } catch (e: ApiException) {
                if (pictureId == id) _state.update { it.copy(loading = false, error = e.message) }
            } finally {
                asking.remove(id)
            }
        }
    }

    // ── Applying ────────────────────────────────────────────────────────────

    /** One suggestion. It's marked as applied once the new version is made. */
    fun apply(id: String) {
        val base = pictureId ?: return
        val s = _state.value.report?.suggestions?.find { it.id == id } ?: return
        if (!s.canApply || !ready()) return
        close()
        redesign.showVersion(base)
        val note = RunNote("Feng shui: ${s.title}.", s.id)
        val premium = redesign.state.value.premium
        val box = s.box
        if (s.isArea && box != null) redesign.changeBox(
            JobRequest(redesign.newKey(), photo = "", kind = JobRequest.REGION, instruction = s.words, mode = JobRequest.CHANGE, target = s.target.ifEmpty { "this part of the room" }, premium = premium),
            base, Piece("spot", "spot", (box[0] + box[2]) / 2, (box[1] + box[3]) / 2, box), note,
        ) else redesign.makeSuggested(JobRequest(redesign.newKey(), photo = "", kind = JobRequest.EDIT, instruction = s.words, premium = premium), base, note)
    }

    /** All that a picture can show, as one new version. */
    fun applyAll() {
        val base = pictureId ?: return
        val report = _state.value.report ?: return
        if (_state.value.applyAllLabel == null || !ready()) return
        close()
        redesign.makeSuggested(JobRequest(redesign.newKey(), photo = "", kind = JobRequest.FENG_SHUI, report = report, premium = redesign.state.value.premium), base, RunNote(FengShui.said(report)))
    }

    private fun ready(): Boolean {
        val s = redesign.state.value
        if (!s.signedIn) _state.update { it.copy(needsSignIn = true, error = "Sign in to make a design.") }
        return s.signedIn && !s.busy
    }

    internal fun forget() {
        asking.values.toList().forEach { it.cancel() }
        asking.clear()
        pictureId = null
        _state.value = FengShuiState()
    }
}
