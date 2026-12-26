package app.decorait.core

import app.decorait.core.area.Outliner
import app.decorait.core.design.Piece
import app.decorait.core.design.Shop
import app.decorait.core.design.ShopConfig
import app.decorait.core.design.ShopList
import app.decorait.core.image.ImageTools
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.AppConfig
import app.decorait.core.net.JobRequest
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What needs a few words first. */
enum class PieceChange { SWAP, KEEP }

/** A number on the picture was picked. */
data class PieceMenu(val number: Int, val piece: Piece, /** null: what to do is still to be picked. */ val change: PieceChange? = null, val words: String = "") {
    val title get() = piece.name
    val prompt get() = if (change == PieceChange.KEEP) "Keep the ${piece.type}. Change the rest:" else "Swap the ${piece.type} for"
    val hint get() = if (change == PieceChange.KEEP) "e.g. make it Scandinavian, paint the walls sage" else "Or type your own"
    /** One tap each: what [ShopModel.swapFor] takes. */
    val ideas get() = if (change == PieceChange.SWAP) Shop.swapIdeas(piece) else emptyList()
    val canApply get() = words.isNotBlank()
}

data class ShopState(
    /** For the version on show; null when there's nothing to list. */
    val list: ShopList? = null,
    /** On the screen. */
    val open: Boolean = false,
    /** The row whose number was picked on the picture. */
    val pickedRow: String? = null,
    /** What's numbered on the picture. */
    val pieces: List<Piece> = emptyList(),
    val menu: PieceMenu? = null,
    /** Has to be shown with the links. */
    val disclosure: String? = null,
)

/** "Shop this look": store searches for what's in a version, and changing one piece of it. Drawn by both apps. */
class ShopModel internal constructor(
    private val scope: CoroutineScope,
    private val worker: CoroutineDispatcher,
    private val api: Api,
    private val redesign: RedesignModel,
    private val outliner: Outliner,
    private val images: ImageTools,
    private val config: suspend () -> AppConfig,
) {
    private val _state = MutableStateFlow(ShopState())
    val state: StateFlow<ShopState> = _state.asStateFlow()
    private var settings: ShopConfig? = null
    private var loading: Job? = null
    /** Versions asked about since the app started: once each, even if it failed. */
    private val asked = mutableSetOf<String>()
    private var last: Picture? = null

    init { scope.launch { redesign.state.collect(::follow) } }

    private fun follow(s: RedesignState) {
        val shown = s.shown.takeIf { s.step == RedesignStep.RESULT && s.showsVersion && !s.generating && !s.openingRoom }
        val settings = settings
        if (settings == null) {
            if (shown != null && loading?.isActive != true) loading = scope.launch {
                this@ShopModel.settings = try { config().shop } catch (_: ApiException) { return@launch }
                follow(redesign.state.value)
            }
            return
        }
        if (shown != null && shown.pieces == null && settings.enabled && s.signedIn && asked.add(shown.id)) ask(shown.id)
        if (shown == last) return
        val same = shown?.id == last?.id
        last = shown
        val pieces = shown?.pieces.orEmpty().takeIf { settings.enabled }.orEmpty()
        _state.update {
            ShopState(
                shown?.let { p -> Shop.list(p.metadata, p.pieces, settings) }, open = same && it.open, pickedRow = it.pickedRow.takeIf { same },
                pieces = pieces, menu = it.menu?.takeIf { m -> same && m.piece in pieces }, disclosure = Shop.DISCLOSURE.takeIf { Shop.hasAffiliateLinks(settings) },
            )
        }
    }

    /** What's in this version, read by the server. Until it answers, or if it can't, the list is from the style and the items picked. */
    private fun ask(id: String) = scope.launch {
        try {
            val bytes = redesign.bytes(id) ?: return@launch
            val size = withContext(worker) { images.size(bytes) } ?: return@launch
            // The picture the outlines are made from too, so it's sent once.
            val small = outliner.small(bytes, size)
            redesign.keepPieces(id, api.withPicture(null, { small }) { api.shopPieces(it) })
        } catch (_: ApiException) { }
    }

    fun open() = _state.update { it.copy(open = it.list != null, pickedRow = null) }
    fun close() = _state.update { it.copy(open = false, pickedRow = null) }

    // ── One piece ───────────────────────────────────────────────────────────

    /** @param number as on the picture, from 1 */
    fun pick(number: Int) = _state.update { s -> s.pieces.getOrNull(number - 1)?.let { s.copy(menu = PieceMenu(number, it)) } ?: s }
    fun closePiece() = _state.update { it.copy(menu = null) }
    /** "Shop": the list, at this piece. */
    fun shopPiece() = _state.update { s -> s.menu?.let { s.copy(menu = null, open = s.list != null, pickedRow = "piece-${it.number}") } ?: s }

    /** null goes back to what can be done with it. */
    fun startChange(change: PieceChange?) = _state.update { it.copy(menu = it.menu?.copy(change = change, words = "")) }
    fun setWords(text: String) = _state.update { it.copy(menu = it.menu?.copy(words = text.take(MAX_WORDS))) }

    fun remove() = send { JobRequest(redesign.newKey(), photo = "", kind = JobRequest.ERASE) }
    fun swapFor(words: String) = send { change(it, JobRequest.CHANGE, Shop.swapInstruction(it, words)) }

    fun apply() {
        val menu = _state.value.menu ?: return
        val words = menu.words.trim()
        if (words.isEmpty()) return
        when (menu.change) {
            PieceChange.SWAP -> swapFor(words)
            PieceChange.KEEP -> send { change(it, JobRequest.KEEP, words) }
            null -> { }
        }
    }

    private fun change(piece: Piece, mode: String, words: String) = JobRequest(
        redesign.newKey(), photo = "", kind = JobRequest.REGION, instruction = words, mode = mode, target = "the ${piece.description}", premium = redesign.state.value.premium,
    )

    /** Its box is the area, and it goes the way of "Edit one thing". */
    private fun send(request: (Piece) -> JobRequest) {
        val piece = _state.value.menu?.piece ?: return
        val s = redesign.state.value
        val shown = s.shown ?: return
        if (s.busy) return
        closePiece()
        if (!s.signedIn) return redesign.problem("Sign in to make a design.")
        redesign.changeBox(request(piece), shown.id, piece)
    }

    internal fun forget() {
        asked.clear()
        last = null
        _state.value = ShopState()
    }

    private companion object { const val MAX_WORDS = 200 }
}
