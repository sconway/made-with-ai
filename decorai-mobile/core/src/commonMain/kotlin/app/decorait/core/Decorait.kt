package app.decorait.core

import app.decorait.core.area.Outliner
import app.decorait.core.auth.Auth
import app.decorait.core.auth.SecureStore
import app.decorait.core.image.ImageTools
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.AppConfig
import app.decorait.core.net.Http
import app.decorait.core.net.json
import app.decorait.core.store.JsonFile
import app.decorait.core.store.Pictures
import app.decorait.core.store.RedesignStore
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.request.url
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import app.decorait.core.sell.Gate
import app.decorait.core.sell.StoreFront
import kotlinx.serialization.json.decodeFromJsonElement
import okio.FileSystem
import okio.Path
import okio.Path.Companion.toPath
import kotlin.time.Clock
import kotlin.time.ExperimentalTime

/**
 * Everything the two apps share, made once when the app starts. The apps draw
 * the models' state and call their functions; they hold no logic of their own.
 *
 * @param baseUrl the DecorAIt server, no trailing slash
 * @param dataDir a folder of the app's own that isn't backed up
 */
@OptIn(ExperimentalTime::class)
class Decorait internal constructor(
    engine: HttpClientEngine,
    fileSystem: FileSystem,
    private val baseUrl: String,
    dataDir: Path,
    secureStore: SecureStore,
    images: ImageTools,
    phone: PhoneText,
    /** For what can be made or downloaded again: the phone may empty it. */
    cacheDir: Path,
    scope: CoroutineScope,
    /** Offer what the server only has in preview. */
    previews: Boolean = false,
    worker: CoroutineDispatcher = Dispatchers.Default,
    /** A style's photo, by its id: they come with the app. */
    stylePhotos: (String) -> ByteArray? = { null },
    /** The phone's own store. */
    store: StoreFront? = null,
    now: () -> Long = { Clock.System.now().toEpochMilliseconds() },
) {
    private val http = Http(engine)
    private val configFile = JsonFile(fileSystem, dataDir / "config.json", AppConfig.serializer())
    private val configLock = Mutex()
    private var fresh: AppConfig? = null

    /** From the server once per launch. Offline, the last one it gave. */
    suspend fun config(): AppConfig = configLock.withLock {
        fresh?.let { return it }
        try {
            json.decodeFromJsonElement<AppConfig>(http.send { url("$baseUrl/api/config") }).also { fresh = it; configFile.write(it) }
        } catch (e: ApiException) {
            configFile.read() ?: throw e
        }
    }

    internal val auth = Auth(http, baseUrl, secureStore, ::config) { now() / 1000 }
    val api = Api(http, baseUrl, auth)
    internal val redesigns = RedesignStore(fileSystem, dataDir / "redesign", now)
    val account = AccountModel(scope, auth, api, ::config, JsonFile(fileSystem, dataDir / "account.json", AccountDetails.serializer()), { outliner.forget(); redesign.forget(); shop.forget(); fengShui.forget(); plans.forget(); builds.forget(); rooms.forget(); library.forget(); share.forget() })
    private val words = Words(phone, now)
    /** Tokens and the monthly plan. */
    val purchases: PurchaseModel = PurchaseModel(scope, auth.session, account.state, api, ::config, words, store, baseUrl) { account.refresh() }
    val redesign: RedesignModel = RedesignModel(scope, worker, auth.session, api, redesigns, images, ::config, words, { purchases.outOfPremium() }) { account.refresh() }
    private val outliner = Outliner(api, images, worker)
    init { RoomChecker(scope, worker, api, redesign, outliner, images) }
    val area: AreaModel = AreaModel(scope, worker, auth.session, api, images, redesign, outliner)
    val arrange: ArrangeModel = ArrangeModel(scope, worker, auth.session, api, images, redesign, outliner, ::config, { account.state.value.premiumLeft }, { purchases.outOfPremium() }, previews)
    val shop: ShopModel = ShopModel(scope, worker, api, redesign, outliner, images, ::config)
    val fengShui: FengShuiModel = FengShuiModel(scope, worker, api, redesign, outliner, images)
    val plans: PlanModel = PlanModel(scope, worker, account.state, { purchases.open(Gate.FLOOR_PLAN) }, api, images, words, fileSystem, JsonFile(fileSystem, dataDir / "plan.json", StoredPlan.serializer()), cacheDir / "share" / "plans")
    val builds: WoodModel = WoodModel(scope, worker, account.state, api, images, words, fileSystem, JsonFile(fileSystem, dataDir / "wood.json", StoredPlan.serializer()), cacheDir / "share" / "builds")
    /** Pictures of a plan's rooms. */
    val rooms: RoomModel = RoomModel(scope, worker, plans, api, images, fileSystem, cacheDir / "share" / "renders", { account.state.value.premiumLeft }, { purchases.outOfPremium() }) { account.refresh() }
    private val pictures = Pictures(fileSystem, cacheDir / "pictures", http)
    val library: LibraryModel = LibraryModel(scope, worker, auth.session, api, pictures, redesign, ::config, words)
    val share: ShareModel = ShareModel(scope, worker, auth.session, api, redesign, images, fileSystem, cacheDir / "share", baseUrl, ::config, words, stylePhotos)
}

/** For Swift, which can't collect a flow: calls back on the main thread, now and on each change. */
class Watch internal constructor(private val job: Job) {
    fun stop() = job.cancel()
}

/** Swift can't read a StateFlow's value as its own type either. */
fun AccountModel.current(): AccountState = state.value

fun PurchaseModel.current(): PurchaseState = state.value

fun PurchaseModel.watch(onChange: (PurchaseState) -> Unit): Watch = state.watch(onChange)

fun AccountModel.watch(onChange: (AccountState) -> Unit): Watch = state.watch(onChange)

fun RedesignModel.current(): RedesignState = state.value

fun RedesignModel.watch(onChange: (RedesignState) -> Unit): Watch = state.watch(onChange)

fun AreaModel.current(): AreaState = state.value

fun AreaModel.watch(onChange: (AreaState) -> Unit): Watch = state.watch(onChange)

fun ArrangeModel.current(): ArrangeState = state.value

fun ArrangeModel.watch(onChange: (ArrangeState) -> Unit): Watch = state.watch(onChange)

fun ShopModel.current(): ShopState = state.value

fun ShopModel.watch(onChange: (ShopState) -> Unit): Watch = state.watch(onChange)

fun FengShuiModel.current(): FengShuiState = state.value

fun FengShuiModel.watch(onChange: (FengShuiState) -> Unit): Watch = state.watch(onChange)

fun PlanModel.current(): PlanState = state.value

fun PlanModel.watch(onChange: (PlanState) -> Unit): Watch = state.watch(onChange)

fun ImportModel.current(): ImportState = state.value

fun ImportModel.watch(onChange: (ImportState) -> Unit): Watch = state.watch(onChange)

fun WoodModel.current(): WoodState = state.value

fun WoodModel.watch(onChange: (WoodState) -> Unit): Watch = state.watch(onChange)

fun RoomModel.current(): RoomState = state.value

fun RoomModel.watch(onChange: (RoomState) -> Unit): Watch = state.watch(onChange)

fun LibraryModel.current(): LibraryState = state.value

fun LibraryModel.watch(onChange: (LibraryState) -> Unit): Watch = state.watch(onChange)

fun ShareModel.current(): ShareState = state.value

fun ShareModel.watch(onChange: (ShareState) -> Unit): Watch = state.watch(onChange)

private fun <T> StateFlow<T>.watch(onChange: (T) -> Unit) = Watch(MainScope().launch(Dispatchers.Main) { collect { onChange(it) } })

internal fun trimmedUrl(url: String) = url.trimEnd('/')
internal fun folder(path: String): Path = path.toPath()
