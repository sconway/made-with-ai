package app.decorait.core.store

import app.decorait.core.design.Catalog
import app.decorait.core.design.FengShuiReport
import app.decorait.core.design.Piece
import app.decorait.core.design.RoomAnswer
import app.decorait.core.net.JobRequest
import app.decorait.core.net.json
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import okio.FileSystem
import okio.IOException
import okio.Path
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

/** One JSON value in one file. Losing it is never an error: a full disk costs the convenience, not the app. */
internal class JsonFile<T>(private val fs: FileSystem, private val path: Path, private val serializer: KSerializer<T>) {
    fun read(): T? = try {
        if (fs.exists(path)) json.decodeFromString(serializer, fs.read(path) { readUtf8() }) else null
    } catch (_: IOException) { null } catch (_: IllegalArgumentException) { null }

    fun write(value: T): Boolean = writeWhole(fs, path) { json.encodeToString(serializer, value).encodeToByteArray() }

    fun delete() { try { fs.delete(path) } catch (_: IOException) { } }
}

/** Written beside and moved into place, so a crash never leaves half a file. */
internal fun writeWhole(fs: FileSystem, path: Path, bytes: () -> ByteArray): Boolean = try {
    fs.createDirectories(path.parent!!)
    val temp = path.parent!! / "${path.name}.tmp"
    fs.write(temp) { write(bytes()) }
    fs.atomicMove(temp, path)
    true
} catch (_: IOException) { false }

/** How a version was made, so it can be made again (the web app's meta.variation). */
@Serializable
data class VersionMeta(
    val prompt: String? = null,
    val model: String? = null,
    val sourceType: String? = null,
    val jobId: String? = null,
    val savedDesignId: String? = null,
    val hd: Boolean = false,
    /** Trimmed to the photo's shape it was enlarged too: the long side it was really drawn at. Its size doesn't make it HD. */
    val drawnAt: Int? = null,
    /** What made it HD: "job:<hdJobId>" is the picture as it is now. */
    val hdJobId: String? = null,
    /** The picture it was made from. */
    val baseId: String? = null,
    /** What was asked for, to ask again. */
    val made: JobRequest? = null,
    /** Kept exactly as the server made it, so "job:<jobId>" is this picture. */
    val whole: Boolean = false,
    /** What the library says about it: style, colors, items (the web app's meta.metadata). */
    val metadata: JsonObject? = null,
    /** The room on the account has it. */
    val inRoom: Boolean = false,
    /** Opened from the library on its own: looking at it doesn't make a room. */
    val fromLibrary: Boolean = false,
    /** The file that says which area [made] was about. Only on this phone. */
    val maskId: String? = null,
    /** What's in it (the web app's meta.pieces); null until that's been read. */
    val pieces: List<Piece>? = null,
    /** The feng shui report on it, once asked for (the web app's meta.fengShui). */
    val fengShui: FengShuiReport? = null,
    /** The file of the photo whose look it has, when its style is "Your photo". Only on this phone. */
    val stylePhotoId: String? = null,
    /** Is it still the same room? null until that's known. The account doesn't keep it. */
    val roomCheck: RoomAnswer? = null,
    /** All that the account had about it, for passing on what this app doesn't know. */
    val account: JsonObject? = null,
)

@Serializable
data class StoredVersion(
    val id: String,
    val meta: VersionMeta = VersionMeta(),
    /** "Version 3" stays that when older ones go. */
    val number: Int = 0,
    /** Its picture's file, once that isn't the first one. */
    val file: String? = null,
)

/** What came of a feng shui report. [said]: about the new version. [suggestionId]: to mark as applied on the report of the picture it began from. */
@Serializable
data class RunNote(val said: String, val suggestionId: String? = null)

/** The design last asked for. [open]: its picture may still be coming. */
@Serializable
data class StoredRun(
    val request: JobRequest,
    val jobId: String? = null,
    val open: Boolean = true,
    /** The version it starts from; null is the photo. */
    val baseId: String? = null,
    /** The file that says which area it's about. */
    val maskId: String? = null,
    val note: RunNote? = null,
    /** The photo whose look to match. */
    val stylePhotoId: String? = null,
) {
    /** Asked for on the Quick Edit screen. Every other change says what it starts from. */
    internal val fromQuickEdit get() = request.isEdit && baseId == null
    /** Typed there. */
    internal val isQuickEdit get() = fromQuickEdit && !request.isArea
}

/** "Your photo" among the styles: its file, and the colors in it. */
@Serializable
data class KeptStylePhoto(val id: String, val colors: List<String> = emptyList())

@Serializable
data class StoredRedesign(
    val schema: Int,
    val savedAt: Long,
    val originalId: String,
    val isRoomEmpty: Boolean,
    val versions: List<StoredVersion> = emptyList(),
    val roomId: String? = null,
    /** Typed before there's a room, or the room's. */
    val name: String? = null,
    /** The room on the account doesn't have [name] yet. */
    val nameUnsaved: Boolean = false,
    /** The app named the room after the day: what's in it can still say more. */
    val namedByDay: Boolean = false,
    /** A design was saved that its room hasn't got yet. */
    val roomBehind: Boolean = false,
    /** The feng shui report on the photo itself. Only on this phone. */
    val photoReport: FengShuiReport? = null,
    val stylePhoto: KeptStylePhoto? = null,
    val run: StoredRun? = null,
    /** The options screen as it was at the last Generate. */
    val choices: JobRequest? = null,
)

/**
 * The room being worked on: its photo and versions, kept on this phone so
 * closing the app loses nothing. The rules are the web app's
 * (src/sessionStore.js): the newest eight versions, and a week.
 */
class RedesignStore internal constructor(private val fs: FileSystem, private val dir: Path, private val nowMs: () -> Long) {
    private val index = JsonFile(fs, dir / "redesign.json", StoredRedesign.serializer())

    /** Start on a new photo; the last room's files go. */
    fun start(original: ByteArray, isRoomEmpty: Boolean): StoredRedesign? {
        val id = newId()
        if (!writeWhole(fs, file(id)) { original }) return null
        return save(StoredRedesign(SCHEMA, nowMs(), id, isRoomEmpty))
    }

    /** null when there is none, it's over a week old, or its photo is gone. */
    fun load(): StoredRedesign? {
        val saved = index.read() ?: return null
        if (saved.schema != SCHEMA || nowMs() - saved.savedAt > MAX_AGE_MS || !fs.exists(file(saved.originalId))) {
            clear()
            return null
        }
        return saved.copy(versions = saved.versions.filter { fs.exists(file(it.picture)) })
    }

    fun setRun(run: StoredRun, choices: JobRequest? = null): StoredRedesign? = load()?.let { save(it.copy(run = run, choices = choices ?: it.choices)) }

    /** A run about one area, with the area. */
    fun setRun(run: StoredRun, mask: ByteArray): StoredRedesign? = if (run.maskId != null && writeWhole(fs, file(run.maskId)) { mask }) setRun(run) else null

    /** @param originalId the room it was picked for */
    fun keepStylePhoto(originalId: String, bytes: ByteArray, colors: List<String>): StoredRedesign? {
        val id = newId()
        if (load()?.originalId != originalId || !writeWhole(fs, file(id)) { bytes }) return null
        return update(originalId) { it.copy(stylePhoto = KeptStylePhoto(id, colors)) }
    }

    /** Keeps a version, and closes the run that made it. */
    fun addVersion(bytes: ByteArray, meta: VersionMeta): StoredRedesign? {
        val current = load() ?: return null
        val id = newId()
        if (!writeWhole(fs, file(id)) { bytes }) return null
        return save(current.copy(versions = (current.versions + StoredVersion(id, meta, (current.versions.maxOfOrNull { it.number } ?: 0) + 1)).takeLast(Catalog.MAX_STORED_VERSIONS), run = current.run?.copy(open = false)))
    }

    /** A room from the library, in place of the one here. [versions]: each picture and how it was made. */
    fun open(original: ByteArray, versions: List<Pair<ByteArray, StoredVersion>>, room: (originalId: String, versions: List<StoredVersion>) -> StoredRedesign): StoredRedesign? {
        val originalId = newId()
        val whole = writeWhole(fs, file(originalId)) { original } && versions.all { (bytes, v) -> writeWhole(fs, file(v.id)) { bytes } }
        return if (whole) save(room(originalId, versions.map { it.second })) else null
    }

    /** @param originalId the room meant: nothing happens if another has taken its place */
    fun update(originalId: String, change: (StoredRedesign) -> StoredRedesign): StoredRedesign? =
        load()?.takeIf { it.originalId == originalId }?.let { save(change(it)) }

    /** Another picture for a version, such as a sharper one. It's a new file, so nothing drawn from the old one is mistaken for it. */
    fun replace(id: String, bytes: ByteArray, change: (VersionMeta) -> VersionMeta): StoredRedesign? {
        val current = load()?.takeIf { r -> r.versions.any { it.id == id } } ?: return null
        val name = newId()
        if (!writeWhole(fs, file(name)) { bytes }) return null
        return save(current.copy(versions = current.versions.map { if (it.id == id) it.copy(file = name, meta = change(it.meta)) else it }))
    }

    /** @param id the photo's, a version's, a mask's or a style photo's */
    fun image(id: String): ByteArray? {
        val at = index.read()?.versions?.find { it.id == id }?.picture ?: id
        return try { fs.read(file(at)) { readByteArray() } } catch (_: IOException) { null }
    }

    /** Where a picture is, for the app to draw. */
    fun imagePath(id: String): String = file(id).toString()
    fun imagePath(version: StoredVersion): String = file(version.picture).toString()

    fun clear() {
        try { fs.deleteRecursively(dir) } catch (_: IOException) { }
    }

    private fun save(value: StoredRedesign): StoredRedesign? {
        val saved = value.copy(savedAt = nowMs())
        if (!index.write(saved)) return null
        // Pictures nothing points to any more.
        val keep = (saved.versions.flatMap { listOfNotNull(it.picture, it.meta.maskId, it.meta.stylePhotoId) } + listOfNotNull(saved.originalId, saved.run?.maskId, saved.run?.stylePhotoId, saved.stylePhoto?.id)).map { file(it).name }.toSet() + "redesign.json"
        try { fs.list(dir).filter { it.name !in keep }.forEach { fs.delete(it) } } catch (_: IOException) { }
        return saved
    }

    private val StoredVersion.picture get() = file ?: id
    private fun file(id: String) = dir / "$id.img"

    @OptIn(ExperimentalUuidApi::class)
    internal fun newId() = Uuid.random().toHexString()

    internal companion object {
        const val SCHEMA = 1
        private const val MAX_AGE_MS = 7L * 24 * 60 * 60 * 1000
    }
}
