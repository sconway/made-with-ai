package app.decorait.core.net

import app.decorait.core.design.FengShuiReport
import app.decorait.core.design.RoomChange
import app.decorait.core.design.ShopConfig
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** GET /api/config: what this server offers, and where sign-in lives. */
@Serializable
data class AppConfig(
    val supabaseUrl: String = "",
    val supabaseAnonKey: String = "",
    val oauthProviders: List<String> = emptyList(),
    val roomsEnabled: Boolean = false,
    /** False until the server has the native apps' tables: nothing can be generated here before then. */
    val jobsEnabled: Boolean = false,
    val shareLinksEnabled: Boolean = false,
    /** Moving furniture on the picture: "on", "preview" (only for trying it out) or "off". */
    val rearrange: String = "off",
    val shop: ShopConfig = ShopConfig(),
    /** The stores whose purchases this server can check: "apple", "google". The apps sell nothing before then. */
    val storePurchases: List<String> = emptyList(),
    val subscription: PlanTerms = PlanTerms(),
    val savedDesigns: KeptDesigns = KeptDesigns(),
)

@Serializable
data class PlanTerms(val monthlyLimit: Int = 50)

/** How many designs each kind of account keeps. */
@Serializable
data class KeptDesigns(val free: Int = 10, val subscriber: Int = 200)

@Serializable
data class Credits(val credits: Int = 0)

@Serializable
data class PlanUsage(val active: Boolean = false, val used: Int = 0, val limit: Int = 0, val remaining: Int = 0)

@Serializable
data class SavedDesign(
    val id: String,
    val prompt: String? = null,
    val model: String? = null,
    val sourceType: String? = null,
    val metadata: JsonObject? = null,
    val createdAt: String? = null,
    val imageUrl: String? = null,
    val roomId: String? = null,
    val roomName: String? = null,
)

@Serializable
data class SavedDesigns(val designs: List<SavedDesign> = emptyList(), val total: Int = 0, val limit: Int = 0, val subscriber: Boolean = false)

@Serializable
data class RoomCard(
    val id: String,
    val name: String,
    val versionCount: Int = 0,
    val fengShuiScore: Int? = null,
    val coverUrl: String? = null,
    val updatedAt: String? = null,
)

@Serializable
internal data class RoomCards(val rooms: List<RoomCard> = emptyList())

/** One version of a room on the account. [meta] is the web app's too: pass on what this app doesn't know. */
@Serializable
data class RoomVersion(val designId: String, val meta: JsonObject? = null, val imageUrl: String? = null)

/** [missing]: versions the library has let go of since. */
@Serializable
data class RoomDetail(val id: String, val name: String, val originalUrl: String? = null, val versions: List<RoomVersion> = emptyList(), val missing: Int = 0)

@Serializable
internal data class RoomSaved(val id: String, val name: String)

/** A floor plan on the account. [previewUrl] is a data URL. */
@Serializable
internal data class PlanCard(val id: String, val name: String = "", @SerialName("updated_at") val updatedAt: String? = null, @SerialName("preview_data_url") val previewUrl: String? = null)

@Serializable
internal data class PlanCards(val layouts: List<PlanCard> = emptyList())

/** Woodworking projects; each one opens as a [PlanDetail]. */
@Serializable
internal data class BuildCards(val projects: List<PlanCard> = emptyList())

/** [state] is the web editor's. */
@Serializable
internal data class PlanDetail(val id: String, val name: String = "", val state: JsonObject? = null)

/** A public page with a before-and-after picture on it. */
@Serializable
data class SharedLink(val id: String, val url: String, val createdAt: String? = null, val views: Int = 0)

@Serializable
data class SharedLinks(val shares: List<SharedLink> = emptyList(), val limit: Int = 0)

@Serializable
data class JobError(val code: String? = null, val message: String = "")

/** A picture being made (the server's lib/jobs.js). */
@Serializable
data class Job(
    val id: String,
    val kind: String = "",
    val status: String,
    val premium: Boolean = false,
    val prompt: String? = null,
    val model: String? = null,
    val sourceType: String? = null,
    val metadata: JsonObject? = null,
    /** The model could have moved a wall: worth asking about ([Api.compareRooms]). */
    val structureCheck: Boolean = false,
    /** "job:<id>": use it as the photo of the next request, with nothing to upload. */
    val image: String? = null,
    val imageUrl: String? = null,
    val error: JobError? = null,
) {
    val isDone get() = status == "succeeded" || status == "failed"
}

@Serializable
internal data class JobAnswer(val job: Job)

@Serializable
data class PaletteChoice(val id: String, val colors: List<String> = emptyList())

/** POST /api/jobs: a redesign of the room, ([EDIT]) a typed change to one picture, a change to one area of it ([REGION], [ERASE]), the same room in another light ([LIGHTING]), all that a feng shui report suggests ([FENG_SHUI]), or the same picture at twice the size ([UPSCALE]). The other kinds come with the screens that use them. */
@Serializable
data class JobRequest(
    /** New for each press of the button; the same when that press is sent again. */
    val clientKey: String,
    val photo: String,
    val roomType: String? = null,
    val furnishedOption: String? = null,
    val photoEmpty: Boolean = false,
    val styleId: String? = null,
    val palette: PaletteChoice? = null,
    val items: List<String> = emptyList(),
    val refinement: String? = null,
    val premium: Boolean = false,
    /** "Your photo" as the style: a second uploaded photo. */
    val reference: String? = null,
    /** The free backup model, offered after the usual one fails. */
    val backup: Boolean = false,
    val kind: String = REDESIGN,
    /** What an [EDIT] or a [REGION] should change. */
    val instruction: String? = null,
    // ── One area ──
    /** The picture with the area in magenta. */
    val marked: String? = null,
    /** White is what an [ERASE] takes out. */
    val mask: String? = null,
    /** [CHANGE] the area, or [KEEP] it and change the rest. */
    val mode: String? = null,
    /** What the area is, when that's known: "the grey sofa under the window". */
    val target: String? = null,
    /** Which light: a key of Catalog.lightingPresets. */
    val preset: String? = null,
    /** What a [FENG_SHUI] makes. */
    val report: FengShuiReport? = null,
    /** What the last try did to the room, for this one to leave as it was. */
    val keepChanges: List<RoomChange>? = null,
    // ── A room of a floor plan: [ROOM_RENDER] ──
    val stylePrompt: String? = null,
    val roomBrief: String? = null,
    /** What was picked for its floor and walls. */
    val finishes: String? = null,
    val roomName: String? = null,
) {
    /** Of a picture that's there, not a new design. */
    internal val isEdit get() = kind != REDESIGN
    /** An edit of one area: the run or version has a mask. */
    internal val isArea get() = kind == REGION || kind == ERASE

    companion object {
        const val REDESIGN = "redesign"
        const val EDIT = "edit"
        const val REGION = "region"
        const val ERASE = "erase"
        const val LIGHTING = "lighting"
        const val UPSCALE = "upscale"
        const val FENG_SHUI = "feng-shui"
        const val ROOM_RENDER = "room-render"
        const val CHANGE = "change"
        const val KEEP = "keep"
    }
}

/** One outline: a PNG, white where the thing is, as a data URL. */
@Serializable
internal data class Outline(val label: String = "", val png: String = "")

@Serializable
internal data class Outlines(val masks: List<Outline> = emptyList())
