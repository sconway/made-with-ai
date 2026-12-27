package app.decorait.core.net

import app.decorait.core.auth.Auth
import app.decorait.core.design.FengShui
import app.decorait.core.design.FengShuiReport
import app.decorait.core.design.Piece
import app.decorait.core.design.PixelSize
import app.decorait.core.design.Shop
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.contentType
import io.ktor.client.plugins.timeout
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import okio.ByteString.Companion.toByteString
import kotlin.io.encoding.Base64

private fun jpegUrl(jpeg: ByteArray) = "data:image/jpeg;base64,${Base64.encode(jpeg)}"

internal fun fromDataUrl(url: String): ByteArray? = try { Base64.decode(url.substringAfter(";base64,")) } catch (_: IllegalArgumentException) { null }

/**
 * A piece of furniture being moved. The pictures are JPEGs.
 * @param loaded other things travel on it
 * @param cut the picture's edge cuts it off
 * @param whole all of it, when it's been turned
 */
internal class ArrangedPiece(val label: String, val loaded: Boolean, val cut: Boolean = false, val close: ByteArray? = null, val whole: ByteArray? = null)

/** The DecorAIt server, as the signed-in account. Every call throws [ApiException]. */
class Api internal constructor(private val http: Http, private val baseUrl: String, private val auth: Auth) {

    private suspend fun call(verb: HttpMethod, path: String, extras: HttpRequestBuilder.() -> Unit = {}): JsonElement {
        val token = auth.accessToken() ?: throw ApiException(401, "SIGNED_OUT", "Sign in to continue.")
        fun request(bearer: String): HttpRequestBuilder.() -> Unit = {
            method = verb
            url("$baseUrl$path")
            header(HttpHeaders.Authorization, "Bearer $bearer")
            extras() // not `build`: HttpRequestBuilder has one of its own
        }
        return try {
            http.send(request(token))
        } catch (e: ApiException) {
            if (e.status != 401) throw e
            // The clock was wrong, or the token was revoked: once more with a new one.
            val fresh = auth.accessToken(rejected = token) ?: throw e
            http.send(request(fresh))
        }
    }

    private fun HttpRequestBuilder.jsonBody(value: JsonElement) {
        contentType(ContentType.Application.Json)
        setBody(value.toString())
    }

    suspend fun credits(): Int = json.decodeFromJsonElement<Credits>(call(HttpMethod.Get, "/api/credits")).credits
    suspend fun planUsage(): PlanUsage = json.decodeFromJsonElement(call(HttpMethod.Get, "/api/subscription/usage"))

    /**
     * Something bought in the phone's store, for the server to check there and put on the account. Sent
     * twice it counts once. 409: OTHER_ACCOUNT or NOT_PAID; 422: INVALID_PURCHASE.
     */
    internal suspend fun handOver(store: String, product: String, receipt: String) {
        call(HttpMethod.Post, "/api/purchases") {
            timeout { requestTimeoutMillis = 60_000 }
            jsonBody(buildJsonObject { put("store", store); put("product", product); put("receipt", receipt) })
        }
    }

    /**
     * Delete the account and everything on it, for good. Safe to ask again if it stopped part way.
     * @return the stores ("apple", "google") that go on billing for a plan: only the person can cancel those
     */
    internal suspend fun deleteAccount(): List<String> = call(HttpMethod.Delete, "/api/account") {
        timeout { requestTimeoutMillis = 120_000 }
        jsonBody(buildJsonObject { put("confirm", "DELETE") })
    }.let { answer -> ((answer as? JsonObject)?.get("storeSubscriptions") as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull } }

    suspend fun designs(offset: Int = 0, limit: Int = 50): SavedDesigns =
        json.decodeFromJsonElement(call(HttpMethod.Get, "/api/designs") { parameter("offset", offset); parameter("limit", limit) })

    suspend fun rooms(): List<RoomCard> = json.decodeFromJsonElement<RoomCards>(call(HttpMethod.Get, "/api/rooms")).rooms

    /** @return the kept design's id. 409 not_saved: the library is over its limit. */
    suspend fun saveDesign(imageRef: String, prompt: String?, model: String?, sourceType: String?, metadata: JsonObject): String =
        json.decodeFromJsonElement<SavedDesign>(call(HttpMethod.Post, "/api/designs") {
            timeout { requestTimeoutMillis = 120_000 }
            jsonBody(buildJsonObject { put("imageUrl", imageRef); put("prompt", prompt); put("model", model); put("sourceType", sourceType); put("metadata", metadata) })
        }).id

    suspend fun deleteDesign(id: String) { call(HttpMethod.Delete, "/api/designs/$id") }

    suspend fun room(id: String): RoomDetail = json.decodeFromJsonElement(call(HttpMethod.Get, "/api/rooms/$id"))

    /** The name that comes back can be another: numbered, or that of the room these designs are in already. */
    internal suspend fun createRoom(name: String, photoRef: String, versions: List<RoomVersion>): RoomSaved =
        json.decodeFromJsonElement(call(HttpMethod.Post, "/api/rooms") {
            timeout { requestTimeoutMillis = 120_000 }
            jsonBody(buildJsonObject { put("name", name); put("original", photoRef); put("versions", json.encodeToJsonElement(versions)) })
        })

    /** Versions not mentioned stay in the room as they are; one that is gets the meta sent. */
    internal suspend fun updateRoom(id: String, name: String?, versions: List<RoomVersion>, /** The name is the app's own idea: numbered if another room has it. */ suggested: Boolean = false): RoomSaved? =
        call(HttpMethod.Patch, "/api/rooms/$id") {
            jsonBody(buildJsonObject {
                name?.let { put("name", it) }
                if (suggested) put("autoName", true)
                if (versions.isNotEmpty()) put("versions", json.encodeToJsonElement(versions))
            })
        }.let { try { json.decodeFromJsonElement<RoomSaved>(it) } catch (_: IllegalArgumentException) { null } }

    suspend fun deleteRoom(id: String) { call(HttpMethod.Delete, "/api/rooms/$id") }

    internal suspend fun plans(): List<PlanCard> = json.decodeFromJsonElement<PlanCards>(call(HttpMethod.Get, "/api/layouts")).layouts
    internal suspend fun plan(id: String): PlanDetail = json.decodeFromJsonElement(call(HttpMethod.Get, "/api/layouts/$id"))

    /** The plan with this name, if there is one. */
    internal suspend fun planNamed(name: String): String? = try {
        json.decodeFromJsonElement<PlanDetail>(call(HttpMethod.Get, "/api/layouts/by-name") { parameter("name", name) }).id
    } catch (e: ApiException) { if (e.status == 404) null else throw e }

    /** @param id the plan to replace; null for a new one. @return its id */
    internal suspend fun savePlan(id: String?, name: String, state: JsonObject, preview: ByteArray?): String =
        json.decodeFromJsonElement<PlanDetail>(call(if (id == null) HttpMethod.Post else HttpMethod.Put, if (id == null) "/api/layouts" else "/api/layouts/$id") {
            timeout { requestTimeoutMillis = 120_000 }
            jsonBody(buildJsonObject { put("name", name); put("state", state); preview?.let { put("preview_data_url", jpegUrl(it)) } })
        }).id

    internal suspend fun deletePlan(id: String) { call(HttpMethod.Delete, "/api/layouts/$id") }

    internal suspend fun builds(): List<PlanCard> = json.decodeFromJsonElement<BuildCards>(call(HttpMethod.Get, "/api/woodworking-projects")).projects
    internal suspend fun build(id: String): PlanDetail = json.decodeFromJsonElement(call(HttpMethod.Get, "/api/woodworking-projects/$id"))

    /** @param id the project to replace; null for a new one. @return its id */
    internal suspend fun saveBuild(id: String?, name: String, state: JsonObject): String =
        json.decodeFromJsonElement<PlanDetail>(call(if (id == null) HttpMethod.Post else HttpMethod.Put, if (id == null) "/api/woodworking-projects" else "/api/woodworking-projects/$id") {
            jsonBody(buildJsonObject { put("name", name); put("state", state) })
        }).id

    internal suspend fun deleteBuild(id: String) { call(HttpMethod.Delete, "/api/woodworking-projects/$id") }

    /** What the layers and pieces of a drawing are, and its rooms' names: up to a minute. */
    internal suspend fun classifyPlan(about: JsonObject): JsonObject =
        call(HttpMethod.Post, "/api/classify-plan") { timeout { requestTimeoutMillis = 180_000 }; jsonBody(about) } as? JsonObject ?: throw unreadable()

    suspend fun sharedLinks(): SharedLinks = json.decodeFromJsonElement(call(HttpMethod.Get, "/api/shares"))

    /** @param preview what a chat shows for the link. Both are JPEGs. */
    suspend fun createLink(card: ByteArray, preview: ByteArray): SharedLink {
        return json.decodeFromJsonElement(call(HttpMethod.Post, "/api/shares") {
            timeout { requestTimeoutMillis = 120_000 }
            jsonBody(buildJsonObject { put("card", jpegUrl(card)); put("og", jpegUrl(preview)) })
        })
    }

    suspend fun deleteLink(id: String) { call(HttpMethod.Delete, "/api/shares/$id") }

    /**
     * Make a request about a picture without sending the picture if the server
     * has it: as [onServer] ("job:<id>"), or uploaded before.
     */
    internal suspend fun <T> withPicture(onServer: String?, picture: () -> ByteArray, mime: String = "image/jpeg", request: suspend (ref: String) -> T): T {
        val ref = onServer ?: uploadPhoto(picture(), mime)
        return try {
            request(ref)
        } catch (e: ApiException) {
            // Cleaned away on the server. If it says which, it may be another picture of the same request.
            val gone = (e.body?.get("ref") as? JsonPrimitive)?.contentOrNull
            if (e.code != "PHOTO_MISSING" || (gone != null && gone != ref)) throw e
            request(uploadPhoto(picture(), mime))
        }
    }

    /**
     * Send a photo once. The id is its SHA-256, so one the server still has
     * isn't sent again.
     * @return the reference every other request uses in its place
     */
    suspend fun uploadPhoto(bytes: ByteArray, mime: String = "image/jpeg"): String = uploading.withLock {
        val id = bytes.toByteString().sha256().hex()
        val path = "/api/photos/$id"
        try {
            call(HttpMethod.Head, path)
            return@withLock "photo:$id"
        } catch (e: ApiException) {
            if (e.status != 404) throw e
        }
        call(HttpMethod.Put, path) {
            timeout { requestTimeoutMillis = 120_000 } // a slow phone signal
            contentType(ContentType.parse(mime))
            setBody(bytes)
        }
        "photo:$id"
    }

    /** One at a time: two parts of the app can want the same picture sent. */
    private val uploading = Mutex()

    /** Outlines of the walls, floor and ceiling ("surfaces": a second or two) or the furniture ("things": up to 20). */
    internal suspend fun outlines(imageRef: String, set: String): List<Outline> =
        json.decodeFromJsonElement<Outlines>(call(HttpMethod.Post, "/api/segment") { jsonBody(buildJsonObject { put("image", imageRef); put("set", set) }) }).masks

    /** The furniture and decor in a picture, and where each piece is. */
    internal suspend fun shopPieces(imageRef: String): List<Piece> =
        Shop.pieces((call(HttpMethod.Post, "/api/shop/pieces") {
            timeout { requestTimeoutMillis = 45_000 }
            jsonBody(buildJsonObject { put("image", imageRef) })
        } as? JsonObject)?.get("pieces"))

    /** What's different about the room itself in a version. @param asked what was asked for */
    internal suspend fun compareRooms(before: String, after: String, asked: String?): JsonElement =
        call(HttpMethod.Post, "/api/structure-check") {
            timeout { requestTimeoutMillis = 45_000 }
            jsonBody(buildJsonObject { put("before", before); put("after", after); put("instruction", asked.orEmpty()) })
        }

    /** A report on the room in a picture; null when the answer isn't one. */
    internal suspend fun fengShui(imageRef: String): FengShuiReport? =
        FengShui.report(call(HttpMethod.Post, "/api/feng-shui") {
            timeout { requestTimeoutMillis = 90_000 }
            jsonBody(buildJsonObject { put("imageBase64", imageRef); put("analysisType", "room-photo") })
        })

    /** What's in the marked area, in a few words. Both are JPEGs. */
    internal suspend fun identify(marked: ByteArray, closeUp: ByteArray?): String? =
        ((call(HttpMethod.Post, "/api/identify-region") {
            timeout { requestTimeoutMillis = 20_000 }
            jsonBody(buildJsonObject { put("markedImage", jpegUrl(marked)); closeUp?.let { put("cropImage", jpegUrl(it)) } })
        } as? JsonObject)?.get("target") as? JsonPrimitive)?.contentOrNull?.ifBlank { null }

    /** The marked wall repainted in a key color: about half a minute, and one of today's free designs. */
    internal suspend fun paintOutline(marked: ByteArray, size: String, key: String): ByteArray? =
        ((call(HttpMethod.Post, "/api/paint-outline") {
            timeout { requestTimeoutMillis = 180_000 }
            jsonBody(buildJsonObject { put("image", jpegUrl(marked)); put("size", size); put("key", key) })
        } as? JsonObject)?.get("image") as? JsonPrimitive)?.contentOrNull?.let(::fromDataUrl)

    /** A slow request about pictures, answered with pictures. */
    private suspend fun drawn(path: String, seconds: Long, body: JsonObject): JsonObject? =
        call(HttpMethod.Post, path) { timeout { requestTimeoutMillis = seconds * 1000 }; jsonBody(body) } as? JsonObject

    private fun JsonObject?.picture(key: String) = (this?.get(key) as? JsonPrimitive)?.contentOrNull?.let(::fromDataUrl)

    private fun unreadable() = ApiException(null, "BAD_PICTURE", "The picture didn’t arrive whole. Please try again.")

    /** The room without the pieces tinted red in [marked]. No token, but only for an account that has one. */
    internal suspend fun clearRoom(size: PixelSize, photo: ByteArray, marked: ByteArray, pieces: List<ArrangedPiece>): ByteArray =
        drawn("/api/rearrange/clear", 200, buildJsonObject {
            put("size", "${size.width}x${size.height}"); put("photo", jpegUrl(photo)); put("marked", jpegUrl(marked)); put("pieces", JsonArray(pieces.map { it.json() }))
        }).picture("image") ?: throw unreadable()

    /** A 3D copy of one piece, about a minute. @return the whole piece as a picture, and the model's file */
    internal suspend fun copyPiece(piece: ArrangedPiece, close: ByteArray, cutout: ByteArray): Pair<ByteArray, ByteArray> {
        val got = drawn("/api/rearrange/model", 340, buildJsonObject { put("piece", piece.json()); put("close", jpegUrl(close)); put("cutout", jpegUrl(cutout)) })
        return (got.picture("picture") ?: throw unreadable()) to (got.picture("model") ?: throw unreadable())
    }

    /** The pieces drawn at their new places: one premium token, up to two takes. */
    internal suspend fun arrangeRoom(size: PixelSize, room: ByteArray, guide: ByteArray, pieces: List<ArrangedPiece>): List<ByteArray> =
        (drawn("/api/rearrange/apply", 200, buildJsonObject {
            put("size", "${size.width}x${size.height}"); put("room", jpegUrl(room)); put("guide", jpegUrl(guide)); put("pieces", JsonArray(pieces.map { it.json() }))
        })?.get("images") as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.let(::fromDataUrl) }.ifEmpty { throw unreadable() }

    private fun ArrangedPiece.json() = buildJsonObject {
        put("label", label); put("loaded", loaded)
        if (cut) put("cut", true)
        close?.let { put("close", jpegUrl(it)) }
        whole?.let { put("turned", true); put("whole", jpegUrl(it)) }
    }

    suspend fun startJob(request: JobRequest): Job {
        val body = JsonObject(json.encodeToJsonElement(request) as JsonObject + ("kind" to JsonPrimitive(request.kind)))
        return json.decodeFromJsonElement<JobAnswer>(call(HttpMethod.Post, "/api/jobs") { jsonBody(body) }).job
    }

    /** The job now, or as soon as it's done if that's within [waitSeconds] (25 at most). */
    suspend fun job(id: String, waitSeconds: Int = 0): Job =
        json.decodeFromJsonElement<JobAnswer>(call(HttpMethod.Get, "/api/jobs/$id") { if (waitSeconds > 0) parameter("wait", waitSeconds) }).job

    /** A finished job's picture. */
    suspend fun download(imageUrl: String): ByteArray = http.bytes(imageUrl)

    /** Waits for a job to finish. A dropped connection isn't the job failing, so it keeps asking. */
    suspend fun awaitJob(id: String): Job {
        var misses = 0
        while (true) {
            try {
                val job = job(id, waitSeconds = 25)
                if (job.isDone) return job
                misses = 0
                delay(250) // never a tight loop, even if the server ignores `wait`
            } catch (e: ApiException) {
                val passing = e.isOffline || e.status!! >= 500 || e.status == 429
                if (!passing || ++misses > 8) throw e
                delay(1000L * misses)
            }
        }
    }
}
