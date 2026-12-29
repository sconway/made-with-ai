package app.decorait.core

import app.decorait.core.auth.*
import app.decorait.core.design.PixelSize
import app.decorait.core.image.*
import app.decorait.core.plan.*
import app.decorait.core.net.*
import app.decorait.core.wood.WoodAxis
import app.decorait.core.sell.*
import app.decorait.core.store.*
import io.ktor.client.engine.mock.*
import io.ktor.client.request.*
import io.ktor.http.*
import io.ktor.http.content.*
import app.decorait.core.plan.read.Pdf
import app.decorait.core.plan.read.PartKind
import app.decorait.core.plan.read.Reading
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import okio.ByteString.Companion.encodeUtf8
import okio.ByteString.Companion.toByteString
import okio.Path.Companion.toPath
import okio.fakefilesystem.FakeFileSystem
import kotlin.math.atan2
import kotlin.math.sin
import kotlin.math.cos
import kotlin.io.encoding.Base64
import kotlin.test.*

private const val USER = "11111111-2222-4333-8444-555555555555"

@OptIn(ExperimentalCoroutinesApi::class)
class CoreTest {
    /** "WxH..." is a picture that size; anything else doesn't open. */
    private class FakeImages : ImageTools {
        var empty = true
        val reshaped = mutableListOf<ShapePlan>()
        override fun size(bytes: ByteArray) = Regex("^(\\d+)x(\\d+)").find(bytes.decodeToString())?.destructured?.let { (w, h) -> PixelSize(w.toInt(), h.toInt()) }
        override fun toRoomPhoto(bytes: ByteArray, maxEdge: Int) = if (size(bytes) == null) null else bytes
        override fun pixels(bytes: ByteArray, width: Int) = Pixels(8, 8, ByteArray(256) { if (empty || it / 8 % 2 == 0) 0 else -1 })
        // "40x30 px" and then the pixels themselves; anything else is a grey picture.
        override fun pixels(bytes: ByteArray, size: PixelSize): Pixels? {
            val from = size(bytes) ?: return null
            val head = "${from.width}x${from.height} px".encodeToByteArray()
            val n = from.width * from.height * 4
            if (bytes.size != head.size + n) return Pixels(size.width, size.height, ByteArray(size.width * size.height * 4) { if (it % 4 == 3) -1 else 120 })
            return Pixels(size.width, size.height, ByteArray(size.width * size.height * 4) {
                val i = it / 4
                bytes[head.size + (i / size.width * from.height / size.height * from.width + i % size.width * from.width / size.width) * 4 + it % 4]
            })
        }
        override fun png(pixels: Pixels) = "${pixels.width}x${pixels.height} px".encodeToByteArray() + pixels.rgba
        override fun jpeg(pixels: Pixels, quality: Int) = png(pixels)
        override fun reshape(bytes: ByteArray, plan: ShapePlan): ByteArray { reshaped += plan; return "${plan.width}x${plan.height} framed".encodeToByteArray() }
        var cards = mutableListOf<Pair<List<String>, CardPlan>>()
        override fun card(pictures: List<ByteArray>, plan: CardPlan): ByteArray { cards += pictures.map { it.decodeToString() } to plan; return "card ${plan.width}".encodeToByteArray() }
        val plans = mutableListOf<Pair<PlanDrawing, Int?>>()
        override fun plan(drawing: PlanDrawing, width: Int, height: Int, pictures: Map<String, ByteArray>, quality: Int?): ByteArray { plans += drawing to quality; return "${width}x$height plan".encodeToByteArray() }
        override fun widthOf(text: String, size: Double, weight: Int, serif: Boolean) = text.length * size / 2
    }

    /** UTC, and no language but English. */
    private object FakeText : PhoneText {
        override fun date(ms: Long, parts: String, english: Boolean): String {
            val iso = kotlin.time.Instant.fromEpochMilliseconds(ms).toString()
            val month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[iso.substring(5, 7).toInt() - 1]
            return when (parts) { "jm" -> iso.substring(11, 16); "y" -> iso.take(4); "MM" -> iso.substring(5, 7); "dd" -> iso.substring(8, 10); "yMMdd" -> iso.take(10); "MMMd" -> "$month ${iso.substring(8, 10).toInt()}"; else -> "$month ${iso.substring(8, 10).toInt()}, ${iso.take(4)}" }
        }
        override fun fold(text: String) = text.lowercase().replace('é', 'e')
    }

    private class MemoryStore : SecureStore {
        val values = mutableMapOf<String, String>()
        override fun read(key: String) = values[key]
        override fun write(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
    }

    /** The phone's store: what's bought waits in [kept] until it's finished. */
    private class FakeMarket : StoreFront {
        override val name = "google"
        override val title = "Google Play"
        var sold: (StorePurchase) -> Unit = {}
        val kept = mutableListOf<StorePurchase>()
        val asked = mutableListOf<Pair<String, String>>()
        val finished = mutableListOf<String>()
        var onSale = true
        var reachable = true
        var result = BuyResult.BOUGHT
        /** Says when the store's sheet closes. */
        var closes: ((() -> Unit) -> Unit) = { it() }
        override fun watch(onPurchase: (StorePurchase) -> Unit) { sold = onPurchase }
        override fun products(ids: List<String>, answer: (List<StoreProduct>) -> Unit) = answer(if (!onSale) emptyList() else ids.reversed().map { StoreProduct(it, "price of ${Sale.tokens(it)}", Sale.tokens(it).takeIf { n -> n > 0 }?.let { n -> "each of $n" }) })
        override fun buy(id: String, account: String, answer: (BuyResult) -> Unit) {
            asked += id to account
            closes {
                if (result == BuyResult.BOUGHT) StorePurchase("p${asked.size}", id, "receipt ${asked.size}", account, false).let { kept += it; sold(it) }
                answer(result)
            }
        }
        override fun owned(restoring: Boolean, answer: (List<StorePurchase>?) -> Unit) = answer(kept.toList().takeIf { reachable })
        override fun finish(purchase: StorePurchase, answer: (Boolean) -> Unit) {
            finished += purchase.id
            kept.removeAll { it.id == purchase.id }
            if (purchase.productId == Sale.PLAN) kept += purchase.run { StorePurchase(id, productId, receipt, account, true) }
            answer(true)
        }
    }

    private class Reply(val status: Int, val body: String, val bytes: ByteArray? = null)
    private object Offline : Exception("no network")

    /** The server and Supabase, in memory. */
    private class World(val test: TestScope, rearrange: String = "on", shop: String = """{"enabled":false}""") {
        val calls = mutableListOf<HttpRequestData>()
        val store = MemoryStore()
        val fs = FakeFileSystem()
        val images = FakeImages()
        val market = FakeMarket()
        var clock = 1_800_000_000_000L
        var tokens = 0
        var offline = false
        val answers = mutableMapOf<String, (HttpRequestData) -> Reply>()

        fun session(confirmed: Boolean = true): String {
            tokens += 1
            return """{"access_token":"at$tokens","refresh_token":"rt$tokens","expires_in":3600,"user":{"id":"$USER","email":"me@example.test"${if (confirmed) ""","email_confirmed_at":"2026-01-01"""" else ""}}}"""
        }

        init {
            answers["GET /api/config"] = { Reply(200, """{"supabaseUrl":"https://supa.test","supabaseAnonKey":"anon","oauthProviders":["google"],"jobsEnabled":true,"new":1,"rearrange":"$rearrange","shop":$shop}""") }
            answers["GET /api/credits"] = { Reply(200, """{"credits":7}""") }
            answers["GET /api/subscription/usage"] = { Reply(200, """{"active":false,"used":0,"limit":50,"remaining":0}""") }
            answers["POST /auth/v1/token"] = { Reply(200, session()) }
            answers["POST /auth/v1/logout"] = { Reply(204, "") }
        }

        val engine = MockEngine(MockEngineConfig().apply {
            dispatcher = StandardTestDispatcher(test.testScheduler)
            addHandler { request ->
                calls += request
                if (offline) throw Offline
                val path = "${request.method.value} ${request.url.encodedPath}"
                val r = (answers[path] ?: answers["${path.substringBeforeLast('/')}/*"])?.invoke(request) ?: Reply(404, """{"error":"Not found"}""")
                respond(r.bytes ?: r.body.encodeToByteArray(), HttpStatusCode.fromValue(r.status), headersOf(HttpHeaders.ContentType, "application/json"))
            }
        })
        val app = Decorait(engine, fs, "https://web.test", "/data".toPath(), store, images, FakeText, "/cache".toPath(), test.backgroundScope, true, StandardTestDispatcher(test.testScheduler), { id -> "400x225 $id".encodeToByteArray().takeIf { id == "japandi" } }, market) { clock }
        val state get() = app.account.state.value
        fun count(path: String) = calls.count { it.url.encodedPath == path }
        fun last(path: String) = calls.last { it.url.encodedPath == path }
        fun signIn() { app.account.signIn("me@example.test", "secret1"); test.runCurrent() }
    }

    private fun HttpRequestData.json() = Json.parseToJsonElement((body as TextContent).text).jsonObject
    private fun JsonObject.str(k: String) = getValue(k).jsonPrimitive.content
    private fun world(rearrange: String = "on", block: suspend World.() -> Unit) = runTest { World(this, rearrange).also { runCurrent() }.block() }

    @Test fun signingInShowsTheAccountAndLastsAcrossLaunches() = world {
        assertFalse(state.signedIn)
        assertEquals(listOf("google"), state.providers)
        signIn()
        assertTrue(state.signedIn)
        assertEquals("me@example.test", state.email)
        assertEquals("7 tokens", state.balance)
        assertEquals("anon", last("/auth/v1/token").headers["apikey"])
        assertEquals("Bearer at1", last("/api/credits").headers["Authorization"])
        // Opened again with no signal: still signed in, with the last numbers.
        offline = true
        val again = Decorait(engine, fs, "https://web.test", "/data".toPath(), store, images, FakeText, "/cache".toPath(), test.backgroundScope, true, StandardTestDispatcher(test.testScheduler)) { clock }
        test.runCurrent()
        assertTrue(again.account.state.value.signedIn)
        assertEquals("7 tokens", again.account.state.value.balance)
    }

    @Test fun aSubscriberSeesThePlan() = world {
        answers["GET /api/subscription/usage"] = { Reply(200, """{"active":true,"used":38,"limit":50,"remaining":12}""") }
        signIn()
        assertEquals("12 of 50 premium designs left this month", state.balance)
    }

    @Test fun aWrongPasswordSaysSoAndAnUnconfirmedEmailOffersToResend() = world {
        answers["POST /auth/v1/token"] = { Reply(400, """{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}""") }
        signIn()
        assertEquals("Invalid login credentials", state.error)
        assertFalse(state.canResend || state.busy || state.signedIn)
        answers["POST /auth/v1/token"] = { Reply(400, """{"error_code":"email_not_confirmed","msg":"Email not confirmed"}""") }
        signIn()
        assertTrue(state.canResend)
        answers["POST /auth/v1/resend"] = { Reply(200, "{}") }
        app.account.resendConfirmation(); test.runCurrent()
        assertEquals("me@example.test", last("/auth/v1/resend").json().str("email"))
        assertNotNull(state.notice)
    }

    @Test fun signingUp() = world {
        app.account.signUp("a@b.test", "secret1", "secret2")
        assertEquals("Passwords do not match", state.error)
        assertEquals(0, count("/auth/v1/signup"))
        answers["POST /auth/v1/signup"] = { Reply(200, """{"id":"$USER","identities":[{"id":"1"}]}""") }
        app.account.signUp(" a@b.test ", "secret1", "secret1"); test.runCurrent()
        assertEquals(SignInStep.CHECK_EMAIL, state.step)
        assertEquals("a@b.test", last("/auth/v1/signup").json().str("email"))
        assertEquals("https://web.test", last("/auth/v1/signup").url.parameters["redirect_to"])
        // An address that has an account: Supabase answers 200 with no identities.
        answers["POST /auth/v1/signup"] = { Reply(200, """{"id":"$USER","identities":[]}""") }
        app.account.signUp("a@b.test", "secret1", "secret1"); test.runCurrent()
        assertEquals(SignInStep.ALREADY_REGISTERED, state.step)
    }

    @Test fun aProviderComesBackWithACodeOnlyThisPhoneCanUse() = world {
        app.account.continueWith("google"); test.runCurrent()
        val url = Url(state.openInBrowser!!)
        assertEquals("/auth/v1/authorize", url.encodedPath)
        assertEquals(AUTH_CALLBACK, url.parameters["redirect_to"])
        val verifier = store.values.getValue(Auth.VERIFIER)
        assertTrue(verifier.length in 43..128)
        assertEquals(Auth.challengeFor(verifier), url.parameters["code_challenge"])
        app.account.browserOpened()
        app.account.opened("$AUTH_CALLBACK?code=abc"); test.runCurrent()
        assertTrue(state.signedIn)
        val sent = last("/auth/v1/token")
        assertEquals("pkce", sent.url.parameters["grant_type"])
        assertEquals("abc" to verifier, sent.json().str("auth_code") to sent.json().str("code_verifier"))
        assertNull(store.values[Auth.VERIFIER])
    }

    @Test fun pkceMatchesTheStandard() = // RFC 7636, appendix B
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", Auth.challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))

    @Test fun linksThatCannotSignIn() = world {
        app.account.opened("$AUTH_CALLBACK?code=abc"); test.runCurrent()
        assertTrue("another device" in state.error!!)
        app.account.opened("$AUTH_CALLBACK?error=access_denied&error_description=You+said+no"); test.runCurrent()
        assertEquals("You said no", state.error)
        app.account.opened("app.decorait://author?code=abc"); test.runCurrent()
        assertNull(state.error)
        assertEquals(0, count("/auth/v1/token"))
    }

    @Test fun anOldTokenIsRefreshedOnceForEveryoneWaiting() = world {
        signIn()
        clock += 3_590_000
        val before = count("/auth/v1/token")
        coroutineScope { repeat(5) { launch { app.api.credits() } } }
        assertEquals(before + 1, count("/auth/v1/token"))
        assertEquals("rt1", last("/auth/v1/token").json().str("refresh_token"))
        assertEquals("Bearer at2", last("/api/credits").headers["Authorization"])
        assertTrue("rt2" in store.values.getValue(Auth.SESSION), "the new refresh token is kept: the old one is spent")
    }

    @Test fun aRefusedTokenIsTriedOnceMore() = world {
        signIn()
        answers["GET /api/credits"] = { r -> if (r.headers["Authorization"] == "Bearer at1") Reply(401, """{"error":"Unauthorized"}""") else Reply(200, """{"credits":3}""") }
        assertEquals(3, app.api.credits())
        answers["GET /api/credits"] = { Reply(401, """{"error":"Unauthorized"}""") }
        val before = count("/api/credits")
        assertEquals(401, assertFailsWith<ApiException> { app.api.credits() }.status)
        assertEquals(before + 2, count("/api/credits"))
    }

    @Test fun onlyARefusalSignsOut() = world {
        signIn()
        clock += 4_000_000
        offline = true
        assertTrue(assertFailsWith<ApiException> { app.api.credits() }.isOffline)
        offline = false
        answers["POST /auth/v1/token"] = { Reply(503, "") }
        assertFailsWith<ApiException> { app.api.credits() }
        test.runCurrent()
        assertTrue(state.signedIn)
        answers["POST /auth/v1/token"] = { Reply(400, """{"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}""") }
        assertEquals("SIGNED_OUT", assertFailsWith<ApiException> { app.api.credits() }.code)
        test.runCurrent()
        assertFalse(state.signedIn)
        assertNull(state.balance)
    }

    @Test fun signingOutClearsThePhoneEvenOffline() = world {
        signIn()
        app.redesigns.start(byteArrayOf(1), false)
        offline = true
        app.account.signOut(); test.runCurrent()
        assertFalse(state.signedIn)
        assertTrue(store.values.isEmpty())
        assertNull(app.redesigns.load())
        assertNull(state.error)
        assertFalse(fs.exists("/data/account.json".toPath()))
    }

    private fun deleting(plan: Boolean = false, block: suspend World.() -> Unit) = world {
        if (plan) answers["GET /api/subscription/usage"] = { Reply(200, """{"active":true,"used":0,"limit":50,"remaining":50}""") }
        answers["DELETE /api/account"] = { Reply(200, """{"deleted":true,"storeSubscriptions":[]}""") }
        signIn(); app.redesigns.start(byteArrayOf(1), false); block()
    }
    private fun World.delete() { app.account.deleteAccount(); test.runCurrent() }

    @Test fun deletingTheAccountClearsThePhone() = deleting {
        assertFalse("monthly plan" in app.account.deleteWarning)
        delete()
        assertEquals("DELETE", last("/api/account").json().str("confirm"))
        assertFalse(state.signedIn); assertFalse(state.busy); assertNull(state.error)
        assertEquals("Your account is deleted.", state.notice)
        assertNull(app.redesigns.load()); assertTrue(store.values.isEmpty()); assertFalse(fs.exists("/data/account.json".toPath()))
        assertTrue(state.deleted)
        signIn(); assertNull(state.notice); assertFalse(state.deleted)
    }

    @Test fun aStorePlanHasToBeCancelledThere() = deleting(plan = true) {
        assertTrue("cancel it there" in app.account.deleteWarning)
        answers["DELETE /api/account"] = { Reply(200, """{"deleted":true,"storeSubscriptions":["google","newer"]}""") }
        delete()
        assertEquals(listOf("Google Play"), state.stillBilled.map { it.name })
        assertTrue("still being billed by Google Play" in state.notice!!)
        app.account.show(SignInStep.SIGN_UP); assertTrue(state.stillBilled.isEmpty()); assertNull(state.notice)
    }

    @Test fun aFailedDeletionLosesNothing() = deleting {
        answers["DELETE /api/account"] = { Reply(500, """{"error":"We couldn’t cancel your subscription, so nothing was deleted. Please try again.","step":"subscription"}""") }
        delete()
        assertTrue(state.signedIn); assertTrue("nothing was deleted" in state.error!!); assertNull(state.notice); assertTrue(app.redesigns.load() != null)
        // Signed out for another reason since: that isn't a deletion.
        app.account.signOut(); test.runCurrent(); assertNull(state.notice)
    }

    private fun World.loseTheAnswer() {
        answers["DELETE /api/account"] = { throw Offline }
        delete()
        assertTrue(state.signedIn); assertTrue("couldn’t confirm" in state.error!!); assertTrue(count("/api/account") == 1)
        listOf("DELETE /api/account", "GET /api/subscription/usage", "GET /api/credits").forEach { answers[it] = { Reply(401, """{"error":"Invalid token"}""") } }
        answers["POST /auth/v1/token"] = { Reply(400, """{"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}""") }
    }

    @Test fun tryingAgainAfterALostAnswerFinishes() = deleting(plan = true) {
        loseTheAnswer(); delete()
        assertFalse(state.signedIn); assertFalse(state.busy); assertNull(state.error); assertNull(app.redesigns.load())
        assertTrue("your account was deleted" in state.notice!!); assertEquals(2, state.stillBilled.size)
    }

    @Test fun aLostAnswerIsNoticedWithoutTryingAgain() = deleting {
        loseTheAnswer(); app.account.refresh(); test.runCurrent()
        assertFalse(state.signedIn); assertNull(app.redesigns.load()); assertTrue("your account was deleted" in state.notice!!); assertTrue(state.stillBilled.isEmpty())
    }

    @Test fun signingOutAfterALostAnswerIsJustSigningOut() = deleting {
        loseTheAnswer(); app.account.signOut(); test.runCurrent(); assertFalse(state.signedIn); assertNull(state.notice)
    }

    @Test fun aPhotoIsSentOnlyIfTheServerLacksIt() = world {
        signIn()
        val id = "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81" // SHA-256 of 1, 2, 3
        answers["PUT /api/photos/$id"] = { Reply(201, """{"id":"$id"}""") }
        assertEquals("photo:$id", app.api.uploadPhoto(byteArrayOf(1, 2, 3)))
        assertEquals("image/jpeg", calls.last().body.contentType.toString())
        answers["HEAD /api/photos/$id"] = { Reply(200, "") }
        app.api.uploadPhoto(byteArrayOf(1, 2, 3))
        assertEquals(1, calls.count { it.method == HttpMethod.Put })
    }

    @Test fun aPictureWantedTwiceAtOnceIsSentOnce() = world {
        signIn()
        val path = "/api/photos/${"400x300 a".encodeUtf8().sha256().hex()}"
        answers["PUT $path"] = { answers["HEAD $path"] = { Reply(200, "") }; Reply(201, "{}") }
        repeat(2) { test.backgroundScope.launch { app.api.uploadPhoto("400x300 a".encodeToByteArray()) } }
        test.runCurrent()
        assertEquals(1, calls.count { it.method == HttpMethod.Put })
    }

    @Test fun aJobIsFollowedThroughADroppedConnection() = world {
        signIn()
        answers["POST /api/jobs"] = { Reply(202, """{"job":{"id":"j1","status":"running"}}""") }
        var asked = 0
        answers["GET /api/jobs/j1"] = {
            when (++asked) { 1 -> throw Offline; 2 -> Reply(502, "<html>"); 3 -> Reply(200, """{"job":{"id":"j1","status":"running"}}"""); else -> Reply(200, """{"job":{"id":"j1","status":"succeeded","image":"job:j1","metadata":{"styleName":"Japandi"}}}""") }
        }
        val job = app.api.startJob(JobRequest(clientKey = "press-0001", photo = "photo:x", roomType = "empty", styleId = "japandi"))
        val sent = last("/api/jobs").json()
        assertEquals("redesign", sent.str("kind"))
        assertEquals("press-0001", sent.str("clientKey"))
        assertFalse("furnishedOption" in sent)
        assertEquals("job:j1", app.api.awaitJob(job.id).image)
        assertEquals("25", last("/api/jobs/j1").url.parameters["wait"])
    }

    @Test fun theServersReasonAndCodeAreKept() = world {
        signIn()
        answers["POST /api/jobs"] = { Reply(429, """{"error":"You've used today's 30 free designs.","code":"DAILY_FREE_LIMIT"}""") }
        val e = assertFailsWith<ApiException> { app.api.startJob(JobRequest("press-0001", "photo:x", "empty")) }
        assertEquals("DAILY_FREE_LIMIT" to 429, e.code to e.status)
        assertTrue(e.message.startsWith("You've used"))
    }

    @Test fun aWifiSignInPageIsNotAnAnswer() = world {
        signIn()
        answers["GET /api/credits"] = { Reply(200, "<html>Welcome to Hotel Wi-Fi</html>") }
        assertTrue(assertFailsWith<ApiException> { app.api.credits() }.isOffline)
    }

    @Test fun theRoomIsKeptWithItsNewestEightVersions() = world {
        val store = app.redesigns
        assertNull(store.load())
        val original = store.start(byteArrayOf(9), isRoomEmpty = true)!!.originalId
        repeat(10) { store.addVersion(byteArrayOf(it.toByte()), VersionMeta(prompt = "v$it")) }
        store.update(original) { it.copy(name = "Den") }
        assertNull(store.update("another room") { it.copy(name = "x") })
        val saved = store.load()!!
        assertEquals((2..9).map { "v$it" }, saved.versions.map { it.meta.prompt })
        assertEquals("Den" to true, saved.name to saved.isRoomEmpty)
        assertEquals(10, fs.list("/data/redesign".toPath()).size, "eight versions, the photo and the index; dropped pictures are deleted")
        assertContentEquals(byteArrayOf(9), fs.read(store.imagePath(original).toPath()) { readByteArray() })
        // Another photo replaces it.
        store.start(byteArrayOf(8), false)
        assertEquals(2, fs.list("/data/redesign".toPath()).size)
        clock += 8L * 24 * 3600 * 1000
        assertNull(store.load())
        assertFalse(fs.exists("/data/redesign".toPath()))
    }

    @Test fun aDamagedFileIsNoRoomRatherThanACrash() = world {
        app.redesigns.start(byteArrayOf(9), false)
        fs.write("/data/redesign/redesign.json".toPath()) { writeUtf8("{\"schema\":") }
        assertNull(app.redesigns.load())
    }

    // ── Redesigning ─────────────────────────────────────────────────────────

    private val World.room get() = app.redesign.state.value
    private fun World.job(id: String, body: String) { answers["GET /api/jobs/$id"] = { Reply(200, """{"job":{"id":"$id",$body}}""") } }
    private fun World.open(photo: String = "400x300 a") { app.redesign.choosePhoto(photo.encodeToByteArray()); test.runCurrent() }
    private fun World.launchAgain() = Decorait(engine, fs, "https://web.test", "/data".toPath(), store, images, FakeText, "/cache".toPath(), test.backgroundScope, true, StandardTestDispatcher(test.testScheduler)) { clock }
    private fun World.posts() = calls.filter { it.method == HttpMethod.Post && it.url.encodedPath == "/api/jobs" }.map { it.json() }
    /** A server that makes pictures: job ids follow the clientKey, as the real one's do. */
    private fun World.server(picture: String = "400x300 made", done: Boolean = true) {
        val keys = mutableListOf<String>()
        answers["POST /api/jobs"] = {
            val key = it.json().str("clientKey")
            if (key !in keys) keys += key
            Reply(202, """{"job":{"id":"j${keys.indexOf(key) + 1}","status":"running"}}""")
        }
        for (n in 1..4) job("j$n", if (done) """"status":"succeeded","prompt":"p$n","imageUrl":"https://cdn.test/j$n"""" else """"status":"running"""")
        for (n in 1..4) answers["GET /j$n"] = { Reply(200, "$picture $n") }
        for (photo in listOf("400x300 a", "400x300 b")) {
            answers["PUT /api/photos/${photo.encodeUtf8().sha256().hex()}"] = { Reply(201, "{}") }
        }
    }

    @Test fun aPhotoBecomesADesignToCompare() = world {
        signIn(); server()
        images.empty = false
        open()
        assertEquals(RedesignStep.OPTIONS, room.step)
        assertFalse(room.roomEmpty)
        app.redesign.generate()
        assertEquals("Choose what to do with the furniture first.", room.error)
        app.redesign.pickApproach(Approach.START_OVER)
        app.redesign.pickStyle("japandi")
        app.redesign.generate()
        assertEquals(RedesignStep.RESULT to true, room.step to room.generating)
        app.redesign.generate(); test.runCurrent()
        val sent = posts().single()
        assertEquals("furnished start-fresh japandi", "${sent.str("roomType")} ${sent.str("furnishedOption")} ${sent.str("styleId")}")
        assertEquals("photo:${"400x300 a".encodeUtf8().sha256().hex()}", sent.str("photo"))
        assertFalse(room.generating)
        assertEquals("Version 1", room.shown?.label)
        assertEquals("Original", room.before?.label)
        assertEquals("400x300 made 1", fs.read(room.shown!!.path.toPath()) { readUtf8() })
        // Another look: a second version, which can be compared with the first.
        app.redesign.showOptions(); app.redesign.pickStyle("coastal"); app.redesign.generate(); test.runCurrent()
        assertEquals("Version 2", room.shown?.label)
        assertEquals(listOf("Original", "Version 1"), room.comparable.map { it.label })
        app.redesign.compareWith(room.versions.first().id)
        assertEquals("Version 1", room.before?.label)
        app.redesign.showVersion(room.versions.first().id)
        assertEquals("Original", room.before?.label, "never compared with itself")
        assertEquals(null, last("/j1").headers["Authorization"], "the picture's own address gets no token")
    }

    @Test fun aResultInAnotherShapeIsTrimmedToThePhoto() = world {
        signIn(); server(picture = "1184x864 made"); open(); app.redesign.generate(); test.runCurrent()
        assertEquals(ShapePlan(16, 0, 1152, 864, 400, 300), images.reshaped.single())
        assertEquals("400x300 framed", fs.read(room.shown!!.path.toPath()) { readUtf8() })
    }

    @Test fun closingTheAppMidDesignLosesNothing() = world {
        signIn(); server(done = false); open(); app.redesign.pickStyle("japandi"); app.redesign.generate(); test.runCurrent()
        assertTrue(room.generating)
        server() // finished while the app was closed
        val again = launchAgain(); test.runCurrent()
        val state = again.redesign.state.value
        assertEquals("Version 1", state.shown?.label)
        assertEquals("japandi", state.styleId)
        assertEquals(1, posts().size, "the design is collected, not made again")
        // And once collected, nothing starts at the next launch.
        assertEquals(RedesignStep.HOME, launchAgain().also { test.runCurrent() }.redesign.state.value.step)
        assertEquals(1, posts().size)
    }

    @Test fun aLostAnswerIsAskedForWithTheSameKey() = world {
        signIn(); server(); open()
        val works = answers.getValue("POST /api/jobs")
        answers["POST /api/jobs"] = { val lost = works(it); throw Offline.also { lost.status } }
        app.redesign.generate(); test.runCurrent()
        assertTrue(room.canRetry && !room.generating && room.versions.isEmpty())
        answers["POST /api/jobs"] = works
        app.redesign.retry(); test.runCurrent()
        assertEquals(1, posts().map { it.str("clientKey") }.toSet().size, "one key, so one picture and one charge")
        assertEquals("Version 1", room.shown?.label)
    }

    @Test fun aFailedModelOffersTheBackup() = world {
        signIn(); server(); open()
        job("j1", """"status":"failed","error":{"code":"MODEL_FAILED","message":"The image model couldn’t process this picture."}""")
        app.redesign.generate(); test.runCurrent()
        assertTrue(room.canTryBackup && room.canRetry)
        assertEquals("The image model couldn’t process this picture.", room.error)
        app.redesign.tryBackup(); test.runCurrent()
        assertEquals("true", posts().last().str("backup"))
        assertEquals(2, posts().map { it.str("clientKey") }.toSet().size)
        assertEquals("Version 1" to null, room.shown?.label to room.error)
    }

    @Test fun aRefusalIsFinalAndPremiumIsCountedAgain() = world {
        signIn(); server(); open()
        val works = answers.getValue("POST /api/jobs")
        answers["POST /api/jobs"] = { Reply(402, """{"error":"No tokens remaining","credits":0}""") }
        app.redesign.setPremium(true); app.redesign.generate(); test.runCurrent()
        assertFalse(room.canRetry)
        assertTrue("Turn off Premium" in room.error!!)
        answers["POST /api/jobs"] = works
        answers["GET /api/credits"] = { Reply(200, """{"credits":6}""") }
        app.redesign.generate(); test.runCurrent()
        assertEquals(6, state.premiumLeft)
    }

    @Test fun aPhotoTheServerCleanedAwayIsSentAgain() = world {
        signIn(); server(); open()
        val works = answers.getValue("POST /api/jobs")
        var first = true
        answers["POST /api/jobs"] = { if (first) { first = false; Reply(409, """{"error":"gone","code":"PHOTO_MISSING"}""") } else works(it) }
        app.redesign.generate(); test.runCurrent()
        assertEquals("Version 1", room.shown?.label)
    }

    @Test fun aFileThatIsNoPhotoAndAnotherRoom() = world {
        signIn(); server(); open(); app.redesign.generate(); test.runCurrent()
        open("not a photo")
        assertEquals("That photo didn’t open. Try another one.", room.error)
        assertEquals(1, room.versions.size, "the room on the phone stays")
        open("400x300 b")
        assertEquals(RedesignStep.OPTIONS to 0, room.step to room.versions.size)
        assertFalse(app.redesign.state.value.openingPhoto)
    }

    @Test fun colorsAndItemsAreSentAndRemembered() = world {
        signIn(); server(); images.empty = false; open()
        assertEquals("From the style" to "Designer’s choice", room.paletteSummary to room.itemsSummary)
        app.redesign.pickApproach(Approach.START_OVER)
        assertEquals("None", room.itemsSummary)
        listOf("rug", "sofa", "tv", "tv").forEach(app.redesign::toggleItem)
        app.redesign.pickPalette("custom")
        assertEquals(listOf("sage green"), room.customColors.map { it.name })
        app.redesign.removeColor(0)
        assertEquals(1, room.customHexes.size, "one always stays")
        repeat(4) { app.redesign.addColor() }
        assertEquals(3, room.customHexes.size)
        app.redesign.setColor(1, "#E8812F"); app.redesign.setColor(2, "nonsense"); app.redesign.removeColor(0)
        assertEquals("orange, terracotta", room.paletteSummary)
        app.redesign.generate(); test.runCurrent()
        val sent = posts().single()
        assertEquals(listOf("sofa", "rug"), sent.getValue("items").jsonArray.map { it.jsonPrimitive.content }, "in the web app's order")
        assertEquals("""{"id":"custom","colors":["#e8812f","#c2643f"]}""", sent.getValue("palette").toString())
        // A typed change isn't a choice on the options screen: those are still there next time.
        app.redesign.setChange("add a lamp"); app.redesign.makeNext(); test.runCurrent()
        val later = launchAgain().also { test.runCurrent() }.redesign.state.value
        assertEquals("orange, terracotta" to "2 items", later.paletteSummary to later.itemsSummary)
        assertEquals(Approach.START_OVER, later.approach)
        // Rearranging adds nothing.
        app.redesign.pickApproach(Approach.REARRANGE); app.redesign.pickPalette("sage-cream"); app.redesign.generate(); test.runCurrent()
        assertFalse(room.showsItems || "items" in posts().last())
        assertEquals("""{"id":"sage-cream"}""", posts().last().getValue("palette").toString())
    }

    @Test fun aTypedChangeBuildsOnThePictureOnShow() = world {
        signIn(); server(); open(); app.redesign.pickStyle("japandi"); app.redesign.generate(); test.runCurrent()
        assertEquals(NextStep.TAKE, room.next)
        app.redesign.setChange("  add a plant ")
        assertEquals(NextStep.CHANGE, room.next)
        app.redesign.makeNext()
        assertEquals("Making your change…" to "Version 1", room.makingTitle to room.makingFrom?.label)
        app.redesign.makeNext(); test.runCurrent()
        val sent = posts().last()
        assertEquals(2, posts().size)
        assertEquals(setOf("clientKey", "photo", "kind", "instruction"), sent.keys, "nothing of the redesign goes with it")
        assertEquals("edit add a plant job:j1", "${sent.str("kind")} ${sent.str("instruction")} ${sent.str("photo")}")
        assertEquals(1, calls.count { it.method == HttpMethod.Put }, "the server has the picture already")
        assertEquals("Version 2" to "", room.shown?.label to room.change)
        // From an older version, and from the photo.
        app.redesign.showVersion(room.versions.first().id)
        assertEquals("Your next change builds on Version 1, not the latest.", room.baseNote)
        app.redesign.showLatest()
        assertNull(room.baseNote)
        app.redesign.showVersion(room.photo!!.id)
        assertEquals("Original" to null, room.shown?.label to room.before)
        assertEquals(NextStep.NEW, room.next)
        app.redesign.setChange("paint it green"); app.redesign.makeNext(); test.runCurrent()
        assertEquals("photo:${"400x300 a".encodeUtf8().sha256().hex()}", posts().last().str("photo"))
        assertEquals("Version 3", room.shown?.label)
    }

    @Test fun anotherTakeRepeatsWhatMadeTheVersion() = world {
        signIn(); server(); open(); app.redesign.pickStyle("japandi"); app.redesign.generate(); test.runCurrent()
        app.redesign.setChange("add a plant"); app.redesign.makeNext(); test.runCurrent()
        app.redesign.pickStyle("coastal")
        app.redesign.makeNext(); test.runCurrent()
        assertEquals("add a plant job:j1", posts().last().let { "${it.str("instruction")} ${it.str("photo")}" }, "from Version 1, as Version 2 was")
        app.redesign.showVersion(room.versions.first().id); app.redesign.setPremium(true); app.redesign.makeNext(); test.runCurrent()
        assertEquals("japandi true", posts().last().let { "${it.str("styleId")} ${it.str("premium")}" })
        assertEquals(4, posts().map { it.str("clientKey") }.toSet().size)
        assertEquals("coastal", room.styleId, "the options screen isn't touched")
    }

    @Test fun aTrimmedOrForgottenPictureIsUploaded() = world {
        signIn(); server(picture = "1184x864 made"); open(); app.redesign.generate(); test.runCurrent()
        val framed = "photo:${"400x300 framed".encodeUtf8().sha256().hex()}"
        answers["PUT /api/photos/${framed.drop(6)}"] = { Reply(201, "{}") }
        app.redesign.setChange("add a plant"); app.redesign.makeNext(); test.runCurrent()
        assertEquals(framed, posts().last().str("photo"), "the server's copy is another shape")
        // Not trimmed, but gone from the server.
        server(); open("400x300 b"); app.redesign.generate(); test.runCurrent()
        val made = room.shown!!.path.let { p -> fs.read(p.toPath()) { readByteString() } }.sha256().hex()
        answers["PUT /api/photos/$made"] = { Reply(201, "{}") }
        val works = answers.getValue("POST /api/jobs")
        answers["POST /api/jobs"] = { if (it.json().str("photo").startsWith("job:")) Reply(409, """{"error":"gone","code":"PHOTO_MISSING"}""") else works(it) }
        app.redesign.setChange("add a plant"); app.redesign.makeNext(); test.runCurrent()
        assertEquals("photo:$made", posts().last().str("photo"))
        assertEquals("Version 2" to null, room.shown?.label to room.error)
    }

    @Test fun aFailedChangeKeepsItsWords() = world {
        signIn(); server(); open(); app.redesign.generate(); test.runCurrent()
        job("j2", """"status":"failed","error":{"code":"MODEL_FAILED","message":"Try the backup model, or Premium."}""")
        app.redesign.setChange("add a plant"); app.redesign.makeNext(); test.runCurrent()
        assertEquals("add a plant" to false, room.change to room.canTryBackup)
        assertFalse("backup" in room.error!!)
        assertTrue(room.canRetry && !room.offersNext)
        app.redesign.setChange("add two plants")
        assertTrue(room.offersNext)
        app.redesign.setPremium(true); app.redesign.retry(); test.runCurrent()
        assertEquals("add a plant job:j1 true", posts().last().let { "${it.str("instruction")} ${it.str("photo")} ${it.str("premium")}" })
        assertEquals("Version 2" to null, room.shown?.label to room.error)
        // A take that failed, with nothing typed: only "Try again", never two ways to start it.
        app.redesign.setChange("")
        job("j4", """"status":"failed","error":{"code":"TIMEOUT","message":"This took too long."}""")
        app.redesign.makeNext(); test.runCurrent()
        assertTrue(room.canRetry && !room.offersNext)
    }

    @Test fun closingTheAppMidChangeLosesNothing() = world {
        signIn(); server(); open(); app.redesign.generate(); test.runCurrent()
        job("j2", """"status":"running"""")
        app.redesign.setChange("add a plant"); app.redesign.makeNext(); test.runCurrent()
        // It failed while the app was closed: the words are still there.
        job("j2", """"status":"failed","error":{"code":"MODEL_FAILED","message":"no"}""")
        val files = fs.list("/data/redesign".toPath()).associateWith { f -> fs.read(f) { readByteString() } }
        launchAgain().also { test.runCurrent() }.redesign.state.value.let { assertEquals(Triple("add a plant", true, "Version 1"), Triple(it.change, it.canRetry, it.shown?.label)) }
        // It worked: it's collected, not made again.
        files.forEach { (f, bytes) -> fs.write(f) { write(bytes) } }
        server()
        launchAgain().also { test.runCurrent() }.redesign.state.value.let { assertEquals("Version 2" to "", it.shown?.label to it.change) }
        assertEquals(2, posts().size)
    }

    @Test fun quickEditChangesThePhotoAsItIs() = world {
        signIn(); server(); open(); app.redesign.pickStyle("japandi"); app.redesign.setPremium(true)
        app.redesign.openQuickEdit()
        assertEquals(Triple(RedesignStep.QUICK_EDIT, false, false), Triple(room.step, room.quickEditPremium, room.canApplyQuickEdit))
        app.redesign.applyQuickEdit(); test.runCurrent()
        assertEquals(0, posts().size, "nothing was asked for")
        app.redesign.setQuickEdit("  paint the walls sage ")
        app.redesign.applyQuickEdit(); app.redesign.applyQuickEdit()
        assertEquals("Making your change…" to "Original", room.makingTitle to room.makingFrom?.label)
        test.runCurrent()
        val sent = posts().single()
        assertEquals(setOf("clientKey", "photo", "kind", "instruction"), sent.keys, "no style, furniture or premium goes with it")
        assertEquals("edit paint the walls sage photo:${"400x300 a".encodeUtf8().sha256().hex()}", "${sent.str("kind")} ${sent.str("instruction")} ${sent.str("photo")}")
        assertEquals(Triple(RedesignStep.RESULT, "Version 1", ""), Triple(room.step, room.shown?.label, room.quickEdit))
        assertEquals("japandi" to true, room.styleId to room.premium, "the options are as they were")
        assertEquals(NextStep.TAKE, room.next)
        // Always the photo, whatever is on show; what's typed under the versions is another thing.
        app.redesign.setChange("half a thought")
        app.redesign.showOptions(); app.redesign.openQuickEdit(); app.redesign.setQuickEdit("add a rug"); app.redesign.setQuickEditPremium(true)
        app.redesign.applyQuickEdit(); test.runCurrent()
        assertEquals("${sent.str("photo")} true", posts().last().let { "${it.str("photo")} ${it.str("premium")}" })
        assertEquals("Version 2" to "half a thought", room.shown?.label to room.change)
        app.redesign.showOptions(); app.redesign.openQuickEdit()
        assertFalse(room.quickEditPremium, "premium is asked for each time")
        assertTrue(app.redesign.back())
        assertEquals(RedesignStep.OPTIONS, room.step)
    }

    @Test fun quickEditNeedsNoChoiceAboutTheFurniture() = world {
        server(); open()
        app.redesign.openQuickEdit(); app.redesign.setQuickEdit("add a rug"); app.redesign.applyQuickEdit(); test.runCurrent()
        assertEquals("Sign in to make a design.", room.error)
        signIn()
        assertEquals("add a rug" to RedesignStep.QUICK_EDIT, room.quickEdit to room.step, "still there after signing in")
        app.redesign.applyQuickEdit(); test.runCurrent()
        assertEquals("Version 1", room.shown?.label)
    }

    @Test fun aFailedQuickEditGoesBackToItsWords() = world {
        signIn(); server(); open(); app.redesign.openQuickEdit()
        job("j1", """"status":"failed","error":{"code":"MODEL_FAILED","message":"no"}""")
        app.redesign.setQuickEdit("add a rug"); app.redesign.applyQuickEdit(); test.runCurrent()
        assertEquals(Triple(RedesignStep.QUICK_EDIT, "add a rug", "Try again"), Triple(room.step, room.quickEdit, room.quickEditLabel))
        assertFalse(room.canTryBackup || "backup" in room.error!!)
        app.redesign.setQuickEdit("add two rugs")
        assertEquals("Apply edit", room.quickEditLabel)
        app.redesign.setQuickEdit("add a rug"); app.redesign.setQuickEditPremium(true)
        app.redesign.applyQuickEdit(); test.runCurrent()
        assertEquals("add a rug true", posts().last().let { "${it.str("instruction")} ${it.str("premium")}" })
        assertEquals(2, posts().map { it.str("clientKey") }.toSet().size)
        assertEquals("Version 1" to null, room.shown?.label to room.error)
    }

    @Test fun aLostQuickEditIsPickedUpNotPaidForTwice() = world {
        signIn(); server(); open(); app.redesign.openQuickEdit()
        val works = answers.getValue("GET /api/jobs/j1")
        answers["GET /api/jobs/j1"] = { Reply(503, "{}") }
        app.redesign.setQuickEdit("add a rug"); app.redesign.setQuickEditPremium(true); app.redesign.applyQuickEdit()
        test.advanceTimeBy(3_600_000); test.runCurrent()
        assertEquals("Try again", room.quickEditLabel)
        // Closed and opened again: it goes on by itself.
        answers["GET /api/jobs/j1"] = works
        val files = fs.list("/data/redesign".toPath()).associateWith { f -> fs.read(f) { readByteString() } }
        launchAgain().also { test.runCurrent() }.redesign.state.value.let {
            assertEquals(Triple("Version 1", "", false), Triple(it.shown?.label, it.quickEdit, it.premium))
        }
        // Or failed meanwhile: the words are there, on their own screen.
        files.forEach { (f, bytes) -> fs.write(f) { write(bytes) } }
        job("j1", """"status":"failed","error":{"code":"MODEL_FAILED","message":"no"}""")
        launchAgain().also { test.runCurrent() }.redesign.state.value.let {
            assertEquals(Triple(RedesignStep.QUICK_EDIT, "add a rug", true), Triple(it.step, it.quickEdit, it.quickEditPremium))
            assertEquals("" to false, it.change to it.premium)
        }
        assertEquals(1, posts().size)
    }

    @Test fun signingOutMidDesignClearsTheRoom() = world {
        signIn(); server(done = false); open(); app.redesign.generate(); test.runCurrent()
        app.account.signOut(); test.runCurrent()
        assertEquals(RedesignState(), room)
        assertFalse(fs.exists("/data/redesign".toPath()))
    }

    // ── Saving, the library and sharing ─────────────────────────────────────

    private val World.library get() = app.library.state.value
    private val World.sharing get() = app.share.state.value
    private fun World.sent(method: HttpMethod, path: String) = calls.filter { it.method == method && it.url.encodedPath == path }.map { it.json() }
    /** An account that keeps designs (d1, d2…) and rooms, besides making pictures. */
    private fun World.account(rooms: Boolean = true) {
        answers["GET /api/config"] = { Reply(200, """{"supabaseUrl":"https://supa.test","supabaseAnonKey":"anon","jobsEnabled":true,"roomsEnabled":$rooms,"shareLinksEnabled":true}""") }
        var n = 0
        answers["POST /api/designs"] = { Reply(201, """{"id":"d${++n}"}""") }
        answers["POST /api/rooms"] = { r -> Reply(201, """{"id":"r1","name":"${r.json().str("name")}"}""") }
        answers["PATCH /api/rooms/r1"] = { Reply(200, """{"id":"r1","name":"x"}""") }
    }
    /** Rooms are asked for once per launch, so the server is set up before the app opens. */
    private fun rooms(enabled: Boolean = true, block: suspend World.() -> Unit) = runTest {
        World(this).apply { account(enabled) }.also { runCurrent() }.apply { signIn(); server() }.block()
    }
    private fun World.design() { open(); app.redesign.pickStyle("japandi"); app.redesign.generate(); test.runCurrent() }
    private fun World.save() { app.redesign.save(); test.runCurrent() }

    @Test fun savingMakesTheRoomThenAddsToIt() = rooms {
        design()
        assertEquals("Room, Jan 15" to 1, room.roomName?.replace(Regex("\\d+$"), "15") to room.unsaved)
        assertEquals(0, count("/api/designs"), "nothing is kept on the account until Save")
        val photos = calls.count { it.method == HttpMethod.Put }
        answers["HEAD /api/photos/${"400x300 a".encodeUtf8().sha256().hex()}"] = { Reply(200, "") }
        app.redesign.save(); app.redesign.save()
        assertEquals("Saving…" to false, room.saveLabel to room.canSave)
        test.runCurrent()
        val kept = sent(HttpMethod.Post, "/api/designs").single()
        assertEquals("job:j1" to "p1", kept.str("imageUrl") to kept.str("prompt"))
        val about = kept.getValue("metadata").jsonObject
        assertEquals("Japandi empty", "${about.str("styleName")} ${about.str("roomType")}")
        val made = sent(HttpMethod.Post, "/api/rooms").single()
        assertEquals("photo:${"400x300 a".encodeUtf8().sha256().hex()}", made.str("original"))
        assertEquals(listOf("d1"), made.getValue("versions").jsonArray.map { it.jsonObject.str("designId") })
        assertEquals(photos, calls.count { it.method == HttpMethod.Put }, "the server has both pictures already")
        assertEquals("Saved as “${room.roomName}”", room.notice)
        assertEquals(Triple("Saved to my designs", false, "r1"), Triple(room.saveLabel, room.canSave, room.roomId))
        assertEquals(0, room.unsaved)
        // The next one saved is added; only it is sent, so what the web keeps with the first stays.
        app.redesign.setChange("add a plant"); app.redesign.makeNext(); test.runCurrent()
        assertTrue(room.canSave)
        save()
        val added = sent(HttpMethod.Patch, "/api/rooms/r1").single()
        assertEquals(setOf("versions"), added.keys)
        val version = added.getValue("versions").jsonArray.single().jsonObject
        assertEquals("d2", version.str("designId"))
        val meta = version.getValue("meta").jsonObject
        assertEquals("Japandi", meta.getValue("metadata").jsonObject.str("styleName"), "a change keeps the style it changed")
        assertEquals("d1", meta.getValue("variation").jsonObject.getValue("app").jsonObject.str("base"))
        assertEquals(1, sent(HttpMethod.Post, "/api/rooms").size)
    }

    @Test fun aRoomIsNamedBeforeAndAfterItIsSaved() = rooms {
        design()
        app.redesign.rename("  Front\n room "); test.runCurrent()
        assertEquals("Front room", room.roomName)
        assertEquals(0, count("/api/rooms"))
        save()
        assertEquals("Front room", sent(HttpMethod.Post, "/api/rooms").single().str("name"))
        app.redesign.rename("  "); app.redesign.rename("Front room"); test.runCurrent()
        assertEquals(0, count("/api/rooms/r1"), "nothing to rename")
        answers["PATCH /api/rooms/r1"] = { throw Offline }
        app.redesign.rename("Den"); test.runCurrent()
        assertEquals("Den" to "The new name wasn’t saved. Try again in a moment.", room.roomName to room.saveProblem)
        // It goes at the next launch.
        account()
        launchAgain().also { test.runCurrent() }.redesign.state.value.let { assertEquals("Den", it.roomName) }
        assertEquals("""{"name":"Den"}""", sent(HttpMethod.Patch, "/api/rooms/r1").last().toString())
        val before = count("/api/rooms/r1")
        launchAgain(); test.runCurrent()
        assertEquals(before, count("/api/rooms/r1"))
    }

    @Test fun whatDidNotSaveSaysSoAndCanBeTriedAgain() = rooms {
        design()
        val works = answers.getValue("POST /api/designs")
        answers["POST /api/designs"] = { throw Offline }
        save()
        assertEquals("This design wasn’t saved. Check your connection and try again.", room.saveProblem)
        assertTrue(room.canSave && room.roomId == null)
        answers["POST /api/designs"] = { Reply(409, """{"error":"Design not saved","code":"not_saved"}""") }
        app.redesign.retrySave(); test.runCurrent()
        assertTrue("over its limit" in room.saveProblem!!)
        // The design is kept but its room isn't: only the room is tried again.
        answers["POST /api/designs"] = works
        answers["POST /api/rooms"] = { Reply(503, "{}") }
        app.redesign.retrySave(); test.runCurrent()
        assertEquals("Your designs are saved, but their room isn’t up to date yet.", room.saveProblem)
        val saves = count("/api/designs")
        account()
        app.redesign.retrySave(); test.runCurrent()
        assertEquals(Triple("r1", null, saves), Triple(room.roomId, room.saveProblem, count("/api/designs")))
    }

    @Test fun atTheRoomLimitTheDesignIsStillKept() = rooms {
        design()
        answers["POST /api/rooms"] = { Reply(409, """{"error":"You have 100 rooms.","code":"ROOM_LIMIT"}""") }
        save()
        assertEquals("Saved to your designs. You have 100 rooms." to null, room.notice to room.saveProblem)
        assertEquals("Saved to my designs", room.saveLabel)
    }

    @Test fun withoutRoomsDesignsAreStillSaved() = rooms(enabled = false) {
        design(); save()
        assertEquals("Saved to your designs." to null, room.notice to room.roomName)
        assertEquals(0, count("/api/rooms"))
        app.library.show(LibraryTab.ROOMS); test.runCurrent()
        assertEquals(LibraryTab.DESIGNS, library.tab)
    }

    private val takeOfD1 = """{"variation":{"app":{"base":"original","made":{"clientKey":"k","photo":"","styleId":"japandi","roomType":"empty"}}},"metadata":{"roomType":"empty","styleName":"Japandi"},"pieces":[{"type":"sofa"}]}"""
    private fun World.keepRoom(versions: Int, missing: Int = 0) {
        answers["GET /api/rooms"] = { Reply(200, """{"rooms":[{"id":"r1","name":"Café","versionCount":$versions,"coverUrl":"https://cdn.test/u/d$versions.jpg?token=${calls.size}","updatedAt":"2026-12-01T10:00:00Z"}]}""") }
        answers["GET /api/rooms/r1"] = { Reply(200, """{"id":"r1","name":"Café","originalUrl":"https://cdn.test/u/original.jpg?t=${calls.size}","missing":$missing,"versions":[${(1..versions).joinToString { """{"designId":"d$it","imageUrl":"https://cdn.test/u/d$it.jpg?t=${calls.size}","meta":${if (it == 1) takeOfD1 else "{}"}}""" }}]}""") }
        for (f in (1..versions).map { "d$it" } + "original") answers["GET /u/$f.jpg"] = { Reply(200, "400x300 $f") }
    }

    @Test fun aRoomOpensWithItsVersions() = rooms {
        keepRoom(versions = 2, missing = 1)
        app.library.show(LibraryTab.ROOMS); test.runCurrent()
        val card = library.items.single()
        assertEquals("Café" to "2 versions · Dec 1, 2026", card.name to card.line)
        val cover = app.library.picture(card.picture!!)
        app.library.open("r1"); test.runCurrent()
        assertTrue(library.opened && library.openingId == null && !room.openingRoom)
        assertEquals(Triple("Café", "Version 2", RedesignStep.RESULT), Triple(room.roomName, room.shown?.label, room.step))
        assertEquals("400x300 original", fs.read(room.before!!.path.toPath()) { readUtf8() })
        assertEquals("1 older version is no longer in your library, so it isn’t shown.", room.notice)
        assertEquals(0 to true, room.unsaved to room.roomEmpty)
        assertEquals(1, count("/u/d2.jpg"), "the cover on the card is the same picture: ${cover}")
        // Another take of what the app made before, on any device.
        app.redesign.showVersion(room.versions.first().id)
        assertEquals(NextStep.TAKE, room.next)
        answers["HEAD /api/photos/${"400x300 original".encodeUtf8().sha256().hex()}"] = { Reply(200, "") }
        app.redesign.makeNext(); test.runCurrent()
        assertEquals("japandi", posts().single().str("styleId"))
        assertEquals("Version 3", room.shown?.label)
        save()
        assertEquals(1, sent(HttpMethod.Patch, "/api/rooms/r1").single().getValue("versions").jsonArray.size, "the pieces of the others are left alone")
        assertEquals(0, sent(HttpMethod.Post, "/api/rooms").size)
    }

    @Test fun aLongRoomOpensWithItsNewestVersions() = rooms {
        keepRoom(versions = 11)
        answers["GET /api/designs"] = { Reply(200, """{"designs":[{"id":"d2","roomId":"r1","roomName":"Café","imageUrl":"https://cdn.test/u/d2.jpg?x"}],"total":1,"limit":200,"subscriber":true}""") }
        app.library.show(LibraryTab.DESIGNS); test.runCurrent()
        app.library.open("d2"); test.runCurrent()
        assertEquals(listOf(2, 5, 6, 7, 8, 9, 10, 11).map { "Version $it" }, room.versions.map { it.label })
        assertEquals("Version 2", room.shown?.label, "the one picked")
        assertTrue(room.notice!!.startsWith("Showing 8 of this room’s 11 versions."))
    }

    @Test fun aDesignWithNoRoomOpensAloneAndIsNotMadeOne() = rooms {
        keepRoom(versions = 1)
        answers["GET /api/designs"] = { Reply(200, """{"designs":[{"id":"d1","sourceType":"quick-edit","imageUrl":"https://cdn.test/u/d1.jpg?x","metadata":{"styleName":"Coastal"}}],"total":1,"limit":10}""") }
        app.library.show(LibraryTab.DESIGNS); test.runCurrent()
        assertEquals("Coastal" to "1 of 10 kept. Free accounts keep the latest 10 designs.", library.items.single().name to library.status)
        app.library.open("d1"); test.runCurrent()
        assertEquals(Triple(null, false, 0), Triple(room.roomName, room.canSave, room.unsaved))
        launchAgain(); test.runCurrent()
        assertEquals(0, count("/api/rooms"))
        app.share.open(); test.runCurrent()
        assertEquals(1, images.cards.last().first.size, "there's no before")
    }

    @Test fun openingWaitsForWhatIsBeingMadeAndAFailureChangesNothing() = rooms {
        design(); keepRoom(versions = 2)
        app.library.show(LibraryTab.ROOMS); test.runCurrent()
        answers["GET /u/d1.jpg"] = { throw Offline }
        app.library.open("r1"); test.runCurrent()
        assertEquals("That room didn’t open. Try again in a moment.", library.error)
        assertEquals(Triple("Version 1", 1, false), Triple(room.shown?.label, room.unsaved, room.busy))
        job("j2", """"status":"running"""")
        app.redesign.setChange("add a plant"); app.redesign.makeNext(); test.runCurrent()
        app.library.open("r1"); test.runCurrent()
        assertTrue("still being made" in library.error!!)
        assertTrue(room.generating && !library.opened)
    }

    @Test fun deletingLeavesWhatIsOnThePhone() = rooms {
        design(); save(); keepRoom(versions = 1)
        app.library.show(LibraryTab.ROOMS); test.runCurrent()
        answers["DELETE /api/rooms/r1"] = { Reply(503, "{}") }
        app.library.delete("r1"); test.runCurrent()
        assertEquals("That room wasn’t deleted. Try again in a moment." to 1, library.error to library.items.size)
        answers["DELETE /api/rooms/r1"] = { Reply(204, "") }
        answers["GET /api/rooms"] = { Reply(200, """{"rooms":[]}""") }
        app.library.delete("r1"); test.runCurrent()
        assertEquals("No rooms yet" to 0, library.emptyTitle to library.items.size)
        assertEquals("Version 1" to null, room.shown?.label to room.roomId)
        val made = sent(HttpMethod.Post, "/api/rooms").size
        launchAgain(); test.runCurrent()
        assertEquals(made, sent(HttpMethod.Post, "/api/rooms").size, "a deleted room doesn't come back by itself")
        // Its design goes too: then it can be saved again.
        answers["GET /api/designs"] = { Reply(200, """{"designs":[{"id":"d1"}],"total":1,"limit":10}""") }
        app.library.show(LibraryTab.DESIGNS); test.runCurrent()
        app.library.delete("d1"); test.runCurrent() // 404: gone already
        assertNull(library.error)
        assertTrue(room.canSave)
    }

    // ── A design up close ───────────────────────────────────────────────────

    private fun World.keepDesigns(vararg designs: String) { answers["GET /api/designs"] = { Reply(200, """{"designs":[${designs.joinToString(",")}],"total":${designs.size},"limit":10}""") } }
    private val den = """{"id":"d1","roomId":"r1","roomName":"Den","createdAt":"2026-12-01T10:00:00Z","sourceType":"room-design","model":"google/nano-banana","prompt":" Furnish it. ","imageUrl":"https://cdn.test/u/d1.jpg?x","metadata":{"style":"Removed item","roomType":"empty"}}"""

    @Test fun aDesignIsLookedAtBeforeItsOpened() = rooms {
        keepRoom(versions = 2); keepDesigns(den, """{"id":"d9"}""")
        app.library.show(LibraryTab.DESIGNS); test.runCurrent()
        app.library.look("gone")
        assertNull(library.details)
        app.library.look("d1")
        val details = library.details!!
        assertEquals("Den" to "Furnish it.", details.item.name to details.prompt)
        assertEquals(listOf("Edit flow: Design Wizard", "Date: Dec 1, 2026", "Model: Nano Banana", "Room type: Empty room", "Style: Removed item"), details.rows.map { "${it.label}: ${it.value}" })
        assertEquals(0, count("/api/rooms/r1"), "looking asks for nothing")
        app.library.closeDetails()
        assertNull(library.details)
        // The list is read again meanwhile, and this one has left its first page.
        app.library.look("d1"); keepDesigns("""{"id":"d9"}"""); app.library.refresh(); test.runCurrent()
        assertEquals("d1", library.details?.item?.id)
        answers["GET /api/rooms/r1"] = { throw Offline }.let { offline -> val works = answers.getValue("GET /api/rooms/r1"); var first = true; { r -> if (first) { first = false; offline() } else works(r) } }
        app.library.open("d1"); test.runCurrent()
        assertEquals("That design didn’t open. Try again in a moment." to true, library.error to (library.details != null))
        app.library.open("d1"); test.runCurrent()
        assertTrue(library.opened && library.details == null)
        assertEquals("Version 1", room.shown?.label)
    }

    @Test fun deletingADesignGoesBackToTheList() = rooms {
        keepDesigns(den)
        app.library.show(LibraryTab.DESIGNS); test.runCurrent(); app.library.look("d1")
        answers["DELETE /api/designs/d1"] = { Reply(503, "{}") }
        app.library.delete("d1"); test.runCurrent()
        assertTrue(library.error != null && library.details != null)
        answers["DELETE /api/designs/d1"] = { Reply(204, "") }; keepDesigns()
        app.library.delete("d1"); test.runCurrent()
        assertEquals(Triple(null, null, 0), Triple(library.error, library.details, library.items.size))
    }

    // ── The same room? ──────────────────────────────────────────────────────

    private val moved = """{"same":false,"changes":[{"part":"the window on the left wall","change":"is gone"},{"part":"a door on the back wall","change":"was added"}]}"""
    /** @param check false: the staging model, which can't move a wall */
    private fun checked(answer: () -> Reply = { Reply(200, moved) }, check: Boolean = true, block: suspend World.() -> Unit) = rooms {
        server("800x600 made") // told from the photo by its size
        answers["PUT /api/photos/*"] = { Reply(201, "{}") }
        for (n in 1..4) job("j$n", """"status":"succeeded","prompt":"p$n","model":"google/nano-banana","structureCheck":$check,"imageUrl":"https://cdn.test/j$n"""")
        answers["POST /api/structure-check"] = { answer() }
        block()
    }
    private fun World.asked() = sent(HttpMethod.Post, "/api/structure-check")

    @Test fun aChangedRoomIsSaidAndTriedAgain() = checked {
        design()
        val body = asked().single()
        assertEquals("p1", body.str("instruction"))
        assertTrue(body.str("before") != body.str("after") && listOf("before", "after").all { body.str(it).startsWith("photo:") })
        assertEquals("The window on the left wall is gone. A door on the back wall was added.", room.roomNote)
        assertEquals(Triple(true, null, false), Triple(room.canRedoRoom, room.redoRoomCost, room.busy))
        app.redesign.setPremium(true)
        assertEquals("Uses one premium generation.", room.redoRoomCost)
        app.redesign.setPremium(false)
        // The photo has nothing to say about itself.
        app.redesign.showVersion(room.photo!!.id)
        assertNull(room.roomNote)
        app.redesign.showLatest()
        // The next one keeps to the room.
        answers["POST /api/structure-check"] = { Reply(200, """{"same":true,"changes":[]}""") }
        app.redesign.redoRoom(); app.redesign.redoRoom(); test.runCurrent()
        assertEquals(2, posts().size)
        assertEquals("""[{"part":"the window on the left wall","change":"is gone"},{"part":"a door on the back wall","change":"was added"}]""", posts().last().getValue("keepChanges").toString())
        assertEquals("japandi" to posts().first().str("photo"), posts().last().str("styleId") to posts().last().str("photo"))
        assertEquals(Triple("Version 2", null, 2), Triple(room.shown?.label, room.roomNote, asked().size))
        // Another take of that one has nothing to put back.
        app.redesign.makeNext(); test.runCurrent()
        assertNull(posts().last()["keepChanges"])
        // The first still says so.
        app.redesign.showVersion(room.versions.first().id)
        assertNotNull(room.roomNote)
    }

    @Test fun aRoomThatsFineIsNotMentionedAgain() = checked {
        design()
        launchAgain().let { again ->
            test.runCurrent()
            assertNotNull(again.redesign.state.value.roomNote, "it's kept with the version")
        }
        app.redesign.keepRoom(); test.runCurrent()
        assertNull(room.roomNote)
        val again = launchAgain(); test.runCurrent()
        assertNull(again.redesign.state.value.roomNote)
        assertEquals(1, asked().size)
        save()
        assertEquals("nano-banana", sent(HttpMethod.Post, "/api/designs").single().str("model"), "as the web app calls it")
        assertEquals(0, count("/api/rooms/r1"), "the account keeps no answer, so there is nothing to send")
    }

    @Test fun anUnansweredCheckSaysNothing() {
        for (reply in listOf({ Reply(503, "{}") }, { throw Offline }, { Reply(200, "[]") })) checked(reply) {
            design()
            assertEquals(1, asked().size)
            assertEquals(Triple(null, null, "Version 1"), Triple(room.roomNote, room.error, room.shown?.label))
        }
        checked(check = false) { design(); assertEquals(0, asked().size, "the staging model keeps the room") }
    }

    @Test fun anEditIsComparedWithWhatItChanged() = checked({ Reply(200, """{"changes":[]}""") }) {
        design()
        app.redesign.setChange("add a plant"); app.redesign.makeNext(); test.runCurrent()
        assertEquals(asked()[0].str("after"), asked()[1].str("before"))
    }

    @Test fun aRoomDeletedElsewhereIsMadeAgainBySaving() = rooms {
        design(); save()
        app.redesign.setChange("add a plant"); app.redesign.makeNext(); test.runCurrent()
        answers["PATCH /api/rooms/r1"] = { Reply(404, """{"error":"Room not found"}""") }
        save()
        assertEquals(listOf("d1", "d2"), sent(HttpMethod.Post, "/api/rooms").last().getValue("versions").jsonArray.map { it.jsonObject.str("designId") })
        assertEquals("r1" to null, room.roomId to room.saveProblem)
    }

    @Test fun theDesignsComeAPageAtATimeAndSearchReadsThemAll() = rooms {
        answers["GET /api/designs"] = { r ->
            val from = r.url.parameters["offset"]!!.toInt()
            // One saved after the first page was read: the pages shift by one.
            val ids = if (from == 0) 1..24 else from..minOf(from + 23, 60)
            Reply(200, """{"designs":[${ids.joinToString { """{"id":"d$it","prompt":"${if (it == 50) "a Café table" else "plain"}"}""" }}],"total":60,"limit":200,"subscriber":true}""")
        }
        app.library.show(LibraryTab.DESIGNS); test.runCurrent()
        assertEquals(24 to true, library.items.size to library.offersSearch)
        app.library.loadMore(); app.library.loadMore(); test.runCurrent()
        assertEquals(47, library.items.size)
        app.library.search("table cafe"); test.runCurrent()
        assertEquals(listOf("d50"), library.items.map { it.id })
        app.library.search("nothing like it")
        assertEquals("Nothing matches “nothing like it”", library.emptyTitle)
        app.library.search("")
        assertEquals(60, library.items.size)
    }

    @Test fun theLibrarySignedOutAndOffline() = rooms {
        offline = true
        app.library.show(LibraryTab.ROOMS); test.runCurrent()
        assertTrue(library.failed && !library.loading)
        offline = false; keepRoom(1)
        app.library.refresh(); test.runCurrent()
        app.library.picture(library.items.single().picture!!)
        offline = true
        app.library.refresh(); test.runCurrent()
        assertEquals(1 to false, library.items.size to library.failed, "what was read stays")
        app.account.signOut(); test.runCurrent()
        assertEquals("Sign in to see your library" to null, library.emptyTitle to library.all)
        assertFalse(fs.exists("/cache/pictures".toPath()))
    }

    @Test fun sharingThePictureUploadsNothing() = rooms {
        design()
        val before = calls.size
        app.share.open(); test.runCurrent()
        val (pictures, plan) = images.cards.single()
        assertEquals(listOf("400x300 a", "400x300 made 1"), pictures)
        assertEquals(1080 to listOf("BEFORE", "AFTER"), plan.width to plan.panels.map { it.label })
        assertEquals("web.test", plan.texts.last().text)
        assertEquals("card 1080", fs.read(sharing.card!!.toPath()) { readUtf8() })
        assertEquals("Before and after: my room, redesigned with DecorAIt. https://web.test", sharing.message)
        assertTrue(calls.drop(before).all { it.method == HttpMethod.Get })
        app.redesign.rename("Kids’ room: 2"); test.runCurrent()
        assertTrue(app.share.picture()!!.endsWith("/Kids’ room 2.jpg"))
    }

    @Test fun aLinkIsMadeOnceAndTakenDown() = rooms {
        design()
        val live = mutableListOf<String>()
        answers["POST /api/shares"] = { live += "s1"; Reply(201, """{"id":"s1","url":"https://web.test/s/s1"}""") }
        answers["GET /api/shares"] = { Reply(200, """{"limit":10,"shares":[${live.joinToString { """{"id":"$it","url":"https://web.test/s/$it","createdAt":"2027-01-02T00:00:00Z","views":1}""" }}]}""") }
        answers["DELETE /api/shares/s1"] = { live.clear(); Reply(204, "") }
        app.share.open(); test.runCurrent()
        assertTrue(sharing.offersLinks && sharing.links.isEmpty())
        app.share.createLink(); app.share.createLink(); test.runCurrent()
        val sent = sent(HttpMethod.Post, "/api/shares").single()
        assertEquals(setOf("card", "og"), sent.keys, "never the photo")
        assertEquals("data:image/jpeg;base64,Y2FyZCAxMDgw", sent.str("card"))
        assertEquals("web.test/s/s1" to "Jan 2 · 1 view", sharing.links.single().let { it.address to it.line })
        app.share.close(); app.share.open(); test.runCurrent()
        assertEquals("https://web.test/s/s1", sharing.link, "the same design keeps its link")
        app.share.stop("s1"); test.runCurrent()
        assertEquals(null to 0, sharing.link to sharing.links.size)
        answers["POST /api/shares"] = { Reply(409, """{"error":"You have 10 shared links.","code":"SHARE_LIMIT"}""") }
        app.share.createLink(); test.runCurrent()
        assertEquals("You have 10 shared links." to false, sharing.error to sharing.busy)
    }

    @Test fun theCardFollowsTheRoomsShape() {
        val wide = ShareCard.card(PixelSize(2048, 1536), PixelSize(1184, 864), "decorait.app")
        assertEquals(1080 to 1666, wide.width to wide.height)
        assertEquals(wide.panels[0].x, wide.panels[1].x)
        val tall = ShareCard.card(PixelSize(1536, 2048), PixelSize(1536, 2048), "decorait.app")
        assertEquals(1440, tall.width)
        assertEquals(tall.panels[0].y, tall.panels[1].y)
        val alone = ShareCard.card(null, PixelSize(1000, 1000), "decorait.app")
        assertEquals(null to 1, alone.panels[0].label to alone.panels.size)
        val preview = ShareCard.linkPreview(PixelSize(2048, 1536), PixelSize(2048, 1536))
        assertEquals(1200 to 630, preview.width to preview.height)
        for (p in wide.panels + tall.panels + alone.panels + preview.panels) assertTrue(p.left >= -1e-9 && p.top >= -1e-9 && p.across <= 1.0001 && p.down <= 1.0001)
    }

    @Test fun anotherAccountNeverGetsTheLastOnesRoom() = rooms {
        design(); save()
        clock += 4_000_000
        val works = answers.getValue("POST /auth/v1/token")
        answers["POST /auth/v1/token"] = { Reply(400, """{"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}""") }
        app.library.refresh(); test.runCurrent()
        assertFalse(room.signedIn)
        assertEquals("Version 1", room.shown?.label)
        answers["POST /auth/v1/token"] = { works(it).let { r -> Reply(200, r.body.replace(USER, "99999999-2222-4333-8444-555555555555")) } }
        signIn()
        assertTrue(room.signedIn && room.photo == null)
    }

    // ── One area ────────────────────────────────────────────────────────────

    private val World.area get() = app.area.state.value
    private fun scene(w: Int = 40, h: Int = 30, color: (Int, Int) -> List<Int>) = "${w}x$h px".encodeToByteArray() + ByteArray(w * h * 4) { i -> if (i % 4 == 3) -1 else color(i / 4 % w, i / 4 / w)[i % 4].toByte() }
    private fun sofa(x: Int, y: Int) = x in 10 until 26 && y in 16 until 26
    private fun wallOnly(x: Int, y: Int) = y < 20 && !sofa(x, y)
    /** A grey wall, a brown floor and a red sofa. */
    private val livingRoom = scene { x, y -> if (sofa(x, y)) listOf(180, 40, 40) else if (y < 20) listOf(200, 200, 200) else listOf(120, 90, 60) }
    private fun outline(label: String, inside: (Int, Int) -> Boolean) = """{"label":"$label","png":"data:image/png;base64,${scene { x, y -> if (inside(x, y)) listOf(255, 255, 255) else listOf(0, 0, 0) }.toByteString().base64()}"}"""

    /** The room above, its outlines, and a model that makes the sofa green and the floor a little lighter. */
    private fun World.livingRoom() {
        server()
        // As the server does: what has been sent is there.
        answers["PUT /api/photos/*"] = { Reply(201, "{}") }
        answers["HEAD /api/photos/*"] = { h -> Reply(if (calls.any { it.method == HttpMethod.Put && it.url == h.url }) 200 else 404, "") }
        answers["POST /api/segment"] = { Reply(200, """{"masks":[${if (it.json().str("set") == "surfaces") outline("wall") { _, y -> y < 20 } else outline("sofa", ::sofa)}]}""") }
        for (n in 1..4) answers["GET /j$n"] = { Reply(200, "", scene { x, y -> if (sofa(x, y)) listOf(40, 160, 60) else if (y < 20) listOf(201, 199, 200) else listOf(124, 94, 64) }) }
        app.redesign.choosePhoto(livingRoom); test.runCurrent()
        app.redesign.openQuickEdit(); app.area.open(); test.advanceTimeBy(500); test.runCurrent()
    }
    private fun World.tap(x: Int, y: Int) { app.area.touch(x / 40.0, y / 30.0, 400.0); app.area.lift(); test.runCurrent() }
    private fun World.brush(vararg to: Pair<Int, Int>) { to.forEachIndexed { i, (x, y) -> if (i == 0) app.area.touch(x / 40.0, y / 30.0, 400.0) else app.area.move(x / 40.0, y / 30.0) }; app.area.lift(); test.runCurrent() }
    private fun World.pixel(of: Picture, x: Int, y: Int): List<Int> { val b = fs.read(of.path.toPath()) { readByteArray() }; return List(3) { b["40x30 px".length + (y * 40 + x) * 4 + it].toInt() and 255 } }
    private fun World.newest(x: Int, y: Int) = pixel(room.versions.last(), x, y)
    /** What was uploaded under a reference. */
    private fun World.upload(ref: String) = calls.first { it.method == HttpMethod.Put && it.url.encodedPath.endsWith(ref.removePrefix("photo:")) }.let { (it.body as OutgoingContent.ByteArrayContent).bytes() }

    @Test fun tappingPicksThingsAndBrushingAddsToThem() = world {
        signIn(); livingRoom()
        assertEquals(Triple(40, 30, true), Triple(area.width, area.height, area.hint.startsWith("Tap anything")))
        assertEquals(listOf("surfaces", "things"), calls.filter { it.url.encodedPath == "/api/segment" }.map { it.json().str("set") })
        assertEquals(1, calls.count { it.method == HttpMethod.Put }, "the small picture goes up once for both")
        tap(18, 20)
        assertEquals("Sofa" to true, area.selected to area.canUndo)
        assertNotNull(area.overlay)
        tap(5, 5)
        assertEquals("Sofa and wall", area.selected)
        tap(5, 5) // let go again
        assertEquals("Sofa", area.selected)
        brush(30 to 25, 36 to 25)
        assertEquals("Sofa, plus what you brushed" to 0, area.selected to area.live.size)
        app.area.undo(); test.runCurrent()
        assertEquals("Sofa", area.selected)
        // Rubbed out, it's no selection: nothing to erase from any more.
        app.area.setErasing(true)
        app.area.setBrush(Brush.LARGE)
        brush(10 to 21, 26 to 21)
        assertEquals(Triple(null, false, true), Triple(area.selected, area.erasing, area.canUndo))
        app.area.clear(); test.runCurrent()
        assertFalse(area.canUndo)
        tap(45, 5) // beside the picture
        assertTrue(area.selected == null && area.hint.startsWith("Tap anything"))
        // By name, for a screen reader.
        assertEquals(listOf("Wall", "Sofa"), area.things.map { it.name })
        app.area.pick(area.things[1].id); test.runCurrent()
        assertEquals("Sofa" to listOf(false, true), area.selected to area.things.map { it.selected })
        app.area.pick(area.things[1].id); test.runCurrent()
        assertNull(area.selected)
        tap(38, 28) // the floor wasn't outlined
        assertTrue(area.selected == null && area.hint.startsWith("Nothing’s outlined there"))
        test.advanceTimeBy(5000)
        assertTrue(area.hint.startsWith("Tap anything"))
        // A second finger takes back what the first began.
        app.area.touch(.1, .1, 400.0); app.area.move(.5, .5); app.area.cancelTouch(); app.area.lift(); test.runCurrent()
        assertTrue(area.selected == null && area.live.isEmpty())
        app.area.close()
        assertFalse(area.open)
        // The outlines are remembered.
        app.area.open(); test.runCurrent()
        assertTrue(area.hint.startsWith("Tap anything"))
        assertEquals(2, count("/api/segment"))
    }

    @Test fun aTapWaitsForTheOutlinesAndBrushingNeedsNone() = world {
        signIn(); livingRoom(); app.area.close()
        answers["POST /api/segment"] = { throw Offline }
        app.redesign.choosePhoto(livingRoom); test.runCurrent()
        app.redesign.openQuickEdit(); app.area.open()
        test.runCurrent()
        assertTrue(area.hint.startsWith("Couldn’t outline this photo"), area.hint)
        tap(18, 20) // a dab
        assertEquals("Brushed area", area.selected)
        app.area.close(); app.account.signOut(); test.runCurrent()
        app.redesign.choosePhoto(livingRoom); test.runCurrent(); app.redesign.openQuickEdit(); app.area.open(); test.runCurrent()
        assertTrue(area.hint.startsWith("Sign in to select"))
        brush(12 to 20, 20 to 20); app.area.remove(); test.runCurrent()
        assertEquals("Sign in to make a design." to 0, room.error to posts().size)
        // Signed in from here, the outlines come, and what was brushed stays.
        answers["POST /api/segment"] = { Reply(200, "{\"masks\":[${outline("sofa", ::sofa)}]}") }
        signIn(); test.advanceTimeBy(500); test.runCurrent()
        assertEquals(listOf(true, "Brushed area", "Sofa"), listOf(area.open, area.selected, area.things.single().name))
    }

    @Test fun removingAThingChangesNothingElse() = world {
        signIn(); livingRoom(); tap(18, 20)
        app.area.remove(); test.runCurrent()
        val sent = posts().single()
        assertEquals("erase", sent.str("kind"))
        assertFalse("instruction" in sent || "marked" in sent || "mode" in sent)
        assertContentEquals(livingRoom, upload(sent.str("photo")))
        val mask = upload(sent.str("mask"))
        fun white(x: Int, y: Int) = mask["40x30 px".length + (y * 40 + x) * 4].toInt() and 255
        assertEquals(listOf(255, 255, 0), listOf(white(18, 20), white(8, 20), white(2, 2)))
        assertEquals(Triple(RedesignStep.RESULT, 1, null), Triple(room.step, room.versions.size, room.notice))
        assertFalse(area.open)
        // The model's sofa; the photo's wall and floor, exactly.
        assertEquals(listOf(40, 160, 60), newest(18, 20))
        assertEquals(listOf(200, 200, 200) to listOf(120, 90, 60), newest(2, 2) to newest(38, 28))
        // The same area again, on the model that has no premium.
        assertEquals(NextStep.TAKE, room.next)
        app.redesign.setPremium(true); app.redesign.makeNext(); test.runCurrent()
        assertEquals(2 to false, room.versions.size to (posts()[1]["premium"]?.jsonPrimitive?.boolean ?: false))
        assertEquals(sent.str("mask") to sent.str("photo"), posts()[1].str("mask") to posts()[1].str("photo"))
    }

    @Test fun aTypedChangeIsReadForWhatItMeans() = world {
        signIn(); livingRoom(); tap(18, 20)
        app.area.toggle(AreaPanel.CHANGE); app.area.change()
        assertEquals(0, posts().size, "nothing typed")
        app.area.setWords("make it green velvet"); app.area.change(); test.runCurrent()
        posts().single().let {
            assertEquals(listOf("region", "change", "make it green velvet"), listOf(it.str("kind"), it.str("mode"), it.str("instruction")))
            assertTrue("target" !in it && "mask" !in it)
            assertFalse(upload(it.str("marked")).contentEquals(livingRoom))
        }
        assertEquals(0, count("/api/identify-region"))
        assertEquals(listOf(200, 200, 200) to listOf(40, 160, 60), newest(2, 2) to newest(18, 20))
        // A removal in other words asks what the thing is, and the model is told that in place of a marker.
        answers["POST /api/identify-region"] = { Reply(200, """{"target":"the green sofa"}""") }
        app.area.open(); test.runCurrent(); assertEquals("Version 1" to false, area.picture?.label to area.fromQuickEdit)
        tap(18, 20); app.area.setWords("take out the sofa"); app.redesign.setPremium(true); app.area.change(); test.runCurrent()
        posts()[1].let { assertEquals("the green sofa" to true, it.str("target") to it.getValue("premium").jsonPrimitive.boolean); assertFalse("marked" in it) }
        // Keeping it: the rest changes, and it doesn't.
        app.redesign.showVersion(room.photo!!.id); app.area.open(); test.runCurrent()
        tap(18, 20); app.area.setWords("Keep this, and repaint the walls."); app.area.change(); test.runCurrent()
        assertEquals("keep", posts()[2].str("mode"))
        assertEquals(listOf(201, 199, 200), newest(2, 2))
        assertTrue(newest(18, 21).zip(listOf(180, 40, 40)).all { (a, b) -> a - b in -3..3 }, "${newest(18, 21)}")
        // "Remove this" is the button, typed.
        app.redesign.showVersion(room.photo!!.id); app.area.open(); test.runCurrent()
        tap(18, 20); app.area.setWords("remove this"); app.area.change(); test.runCurrent()
        assertEquals("erase", posts()[3].str("kind"))
    }

    @Test fun aChangeThatDidNothingSaysSo() = world {
        signIn(); livingRoom(); tap(18, 20)
        answers["GET /j1"] = { Reply(200, "", livingRoom) }
        app.area.remove(); test.runCurrent()
        assertTrue(room.notice!!.startsWith("That area barely changed"))
    }

    @Test fun aFailedAreaComesBackWithItsSelection() = world {
        signIn(); livingRoom(); tap(18, 20)
        val works = answers.getValue("GET /api/jobs/j1")
        job("j1", """"status":"failed","error":{"code":"MODEL_FAILED","message":"no"}""")
        app.area.setWords("make it blue"); app.area.change(); test.runCurrent()
        assertEquals(listOf(true, "Sofa", "make it blue"), listOf(area.open, area.selected, area.words))
        assertEquals(Triple(RedesignStep.QUICK_EDIT, true, false), Triple(room.step, room.canRetry, room.canTryBackup))
        app.redesign.retry(); test.runCurrent()
        assertNotEquals(posts()[0].str("clientKey"), posts()[1].str("clientKey"))
        assertEquals(posts()[0].str("marked"), posts()[1].str("marked"))
        assertEquals(1 to false, room.versions.size to area.open)
        // Something else picked: there's nothing to try again.
        answers["GET /api/jobs/j3"] = answers.getValue("GET /api/jobs/j1")
        app.area.open(); test.runCurrent(); tap(18, 20); app.area.remove(); test.runCurrent()
        assertTrue(room.canRetry && area.open)
        tap(5, 5)
        assertEquals(null to false, room.error to room.canRetry)
        answers["GET /api/jobs/j1"] = works
        app.area.close()
        assertEquals(RedesignStep.RESULT, room.step)
    }

    @Test fun anAreaSurvivesTheAppClosing() = world {
        signIn(); livingRoom(); tap(18, 20)
        val works = answers.getValue("GET /api/jobs/j1")
        job("j1", """"status":"running"""")
        app.area.setWords("make it blue"); app.redesign.setQuickEditPremium(true); app.area.change(); test.runCurrent()
        assertTrue(room.generating && !area.open)
        answers["GET /api/jobs/j1"] = works
        val again = launchAgain(); test.runCurrent()
        again.redesign.state.value.let { assertEquals(Triple(1, "", ""), Triple(it.versions.size, it.change, it.quickEdit)) }
        assertEquals(1, posts().size)
        // Only the sofa, though the selection was made before.
        val made = again.redesign.state.value.versions.last()
        assertEquals(listOf(200, 200, 200) to listOf(40, 160, 60), pixel(made, 2, 2) to pixel(made, 18, 20))
    }

    @Test fun paintingWhatWasBrushedUsesNoNetwork() = world {
        livingRoom() // signed out
        brush(4 to 6, 30 to 6)
        app.area.toggle(AreaPanel.PAINT); test.runCurrent()
        assertFalse(area.canPaint)
        app.area.setHex("#3e5"); assertEquals("#33EE55", area.color)
        app.area.setHex("#3e52"); assertEquals(null, area.color)
        app.area.setHex("#3E5245"); test.runCurrent()
        assertNotNull(area.preview)
        val before = calls.size
        app.area.paint(); test.runCurrent()
        assertEquals(before, calls.size)
        assertEquals(Triple(RedesignStep.RESULT, 1, false), Triple(room.step, room.versions.size, area.open))
        assertEquals(listOf(200, 200, 200) to listOf(180, 40, 40), newest(4, 18) to newest(18, 20))
        assertNotEquals(listOf(200, 200, 200), newest(12, 6))
        assertEquals(NextStep.NEW, room.next, "paint isn't a model's take")
        // Painted again: both paints are remembered, latest last.
        app.area.open(); test.runCurrent(); brush(4 to 12, 30 to 12); app.area.toggle(AreaPanel.PAINT); app.area.pickColor("#F2EFE8"); app.area.paint(); test.runCurrent()
        val kept = launchAgain().redesigns.load()!!.versions.last().meta
        assertEquals("paint" to "quick-edit", kept.model to kept.sourceType)
        assertEquals(listOf("#3E5245", "#F2EFE8"), kept.metadata!!.getValue("paints").jsonArray.map { it.jsonObject.str("hex") })
    }

    // ── Another light ───────────────────────────────────────────────────────

    @Test fun anotherLightIsAVersionOfTheOneOnShow() = world {
        signIn(); server(); open(); app.redesign.generate(); test.runCurrent()
        app.redesign.setChange("half a thought"); app.redesign.setPremium(true)
        app.redesign.relight("golden")
        assertEquals("Changing the light…" to "Version 1", room.makingTitle to room.makingFrom?.label)
        app.redesign.relight("night"); test.runCurrent()
        assertEquals(2, posts().size, "one at a time")
        posts()[1].let {
            assertEquals(setOf("clientKey", "photo", "kind", "preset", "premium"), it.keys)
            assertEquals(listOf("lighting", "golden", "true"), listOf(it.str("kind"), it.str("preset"), it.str("premium")))
        }
        assertEquals(Triple("Version 2", "half a thought", 2), Triple(room.shown?.label, room.change, room.versions.size))
        // The same light again, from the same version.
        app.redesign.setChange(""); assertEquals(NextStep.TAKE, room.next)
        app.redesign.makeNext(); test.runCurrent()
        assertEquals(listOf("golden", posts()[1].str("photo")), listOf(posts()[2].str("preset"), posts()[2].str("photo")))
        // It failed: said, and "Try again" is the same light.
        job("j4", """"status":"failed","error":{"code":"MODEL_FAILED","message":"no"}""")
        app.redesign.relight("evening"); test.runCurrent()
        assertTrue("change the light" in room.error!! && room.canRetry && !room.canTryBackup)
        app.redesign.retry(); test.runCurrent()
        assertEquals("evening", posts()[4].str("preset"))
    }

    // ── Moving the furniture ────────────────────────────────────────────────

    private val World.arrange get() = app.arrange.state.value
    private fun table(x: Int, y: Int) = x in 30 until 37 && y in 18 until 24
    private fun JsonObject.image(k: String) = fromDataUrl(str(k))!!
    private fun at(picture: ByteArray, x: Int, y: Int): List<Int> { val w = picture.decodeToString(0, 12).substringBefore('x').toInt(); val h = picture.decodeToString(0, 16).substringAfter('x').substringBefore(' ').toInt(); val from = "${w}x$h px".length; return List(3) { picture[from + (y * h / 30 * w + x * w / 40) * 4 + it].toInt() and 255 } }
    private fun png(picture: ByteArray) = "data:image/png;base64,${picture.toByteString().base64()}"
    /** Without the sofa. */
    private val emptied = scene { x, y -> if (table(x, y)) listOf(40, 40, 160) else if (y < 20) listOf(200, 200, 200) else listOf(120, 90, 60) }

    /** A version with a sofa and a table, on a server that can move them. */
    private fun World.furnished() {
        signIn(); livingRoom()
        val photo = scene { x, y -> if (sofa(x, y)) listOf(180, 40, 40) else if (table(x, y)) listOf(40, 40, 160) else if (y < 20) listOf(200, 200, 200) else listOf(120, 90, 60) }
        answers["POST /api/segment"] = {
            Reply(200, """{"masks":[${when (it.json().str("set")) { "surfaces" -> outline("floor") { x, y -> y >= 20 && !sofa(x, y) && !table(x, y) }; "things" -> outline("sofa", ::sofa) + "," + outline("table", ::table); else -> outline("vase") { x, y -> x in 32 until 35 && y in 15 until 19 } }}]}""")
        }
        answers["POST /api/rearrange/clear"] = { Reply(200, """{"image":"${png(emptied)}"}""") }
        answers["GET /j1"] = { Reply(200, "", photo) }
        app.area.close(); app.redesign.setQuickEdit("x"); app.redesign.applyQuickEdit(); test.runCurrent()
        app.arrange.setAcross(400.0)
    }
    private fun World.drag(from: Pair<Int, Int>, vararg to: Pair<Int, Int>) { app.arrange.touch(from.first / 40.0, from.second / 30.0); to.forEach { app.arrange.move(it.first / 40.0, it.second / 30.0) }; app.arrange.lift(); test.runCurrent() }
    private fun World.sent(path: String) = calls.filter { it.url.encodedPath == "/api/rearrange/$path" }.map { it.json() }

    @Test fun furnitureIsDraggedAndItsPlaceClearedInTheBackground() = world {
        furnished()
        app.arrange.open()
        assertEquals(Triple(true, true, "Finding the furniture…"), Triple(arrange.open, arrange.working, arrange.status))
        test.runCurrent()
        assertEquals(setOf("Sofa", "Table"), arrange.things.map { it.name }.toSet())
        assertEquals("Drag any piece of furniture." to false, arrange.status to arrange.canApply)
        assertTrue(arrange.room == null && arrange.layers.isEmpty())
        drag(18 to 21, 18 to 21) // a tap picks it
        assertEquals(listOf("Sofa", false, true), listOf(arrange.selected, arrange.moved, arrange.canRotate))
        assertEquals("Sofa: drag it, or press Rotate.", arrange.status)
        assertNotNull(arrange.outline)
        drag(18 to 21, 16 to 22, 12 to 23)
        assertEquals(listOf(true, true, "Clearing the old spot. Keep going."), listOf(arrange.canApply, arrange.canUndo, arrange.status))
        assertEquals(2, arrange.layers.size, "its shadow, and the sofa")
        assertEquals(0, sent("clear").size, "it may be picked up again")
        // Further down is nearer, so bigger.
        assertTrue(arrange.layers[1].width > arrange.outline!!.width * .5)
        assertNotNull(arrange.room)
        test.advanceTimeBy(701); test.runCurrent()
        sent("clear").single().let {
            assertEquals(setOf("size", "photo", "marked", "pieces"), it.keys)
            assertEquals("""[{"label":"sofa","loaded":false}]""", it["pieces"].toString())
            assertEquals(listOf(180, 40, 40), at(it.image("photo"), 18, 21))
            assertTrue(at(it.image("marked"), 2, 25) == listOf(120, 90, 60) && at(it.image("marked"), 18, 17)[0] > 200)
        }
        assertEquals("Apply makes two versions for 1 premium token.", arrange.status)
        // Where it was is floor now, in the room under it.
        val room = arrange.room!!
        fun there(x: Int, y: Int) = List(3) { room.rgba[(y * room.width / 40 * room.width + x * room.width / 40) * 4 + it].toInt() and 255 }
        assertTrue(there(24, 23).zip(listOf(120, 90, 60)).all { (a, b) -> a - b in -12..12 }, "${there(24, 23)}")
        // Undone, it's the picture as it was.
        app.arrange.undo(); test.advanceTimeBy(1000); test.runCurrent()
        assertTrue(!arrange.moved && !arrange.canUndo && arrange.room == null)
        // Closed and opened again: nothing is paid for twice.
        assertTrue(app.arrange.close()); assertFalse(arrange.open)
        val outlined = count("/api/segment")
        app.arrange.open(); test.runCurrent()
        assertEquals(outlined, count("/api/segment"))
        app.arrange.nudge(arrange.things.first { it.name == "Sofa" }.id, -1, 0); test.advanceTimeBy(1000); test.runCurrent()
        assertEquals(true to 1, arrange.moved to sent("clear").size)
    }

    @Test fun applyingMakesTwoVersionsWithNothingElseChanged() = world {
        furnished(); app.arrange.open(); test.runCurrent()
        // The model draws the sofa where it was asked to; the first time it forgets.
        fun answer(there: Boolean) = scene { x, y -> if (there && x in 4 until 21 && y in 17 until 28) listOf(178, 42, 40) else if (table(x, y)) listOf(90, 90, 90) else if (y < 20) listOf(200, 200, 200) else listOf(120, 90, 60) }
        answers["POST /api/rearrange/apply"] = { Reply(200, """{"images":["${png(answer(true))}","${png(answer(false))}"]}""") }
        drag(18 to 21, 15 to 22, 12 to 23)
        app.arrange.apply()
        assertEquals(Triple(true, false, "Clearing the old spot first…"), Triple(arrange.applying, arrange.canApply, arrange.status))
        assertTrue(room.busy && !app.arrange.close() && arrange.open, "nothing takes the room's place meanwhile")
        test.runCurrent()
        sent("apply").single().let {
            assertEquals(setOf("size", "room", "guide", "pieces"), it.keys)
            val piece = it.getValue("pieces").jsonArray.single().jsonObject
            assertEquals(setOf("label", "loaded", "close"), piece.keys)
            assertTrue(at(it.image("room"), 24, 23)[0] < 140, "without the sofa")
            assertTrue(at(it.image("guide"), 12, 22)[0] > 140, "with a faint one in its new place")
        }
        assertEquals(Triple(false, 3, "Version 3"), Triple(arrange.open, room.versions.size, room.shown?.label))
        assertEquals("Two versions made: this is Version 3. Version 2 is the other one.", room.notice)
        // The one with a sofa is on show. The table is still the photo's own.
        assertTrue(newest(12, 23)[0] > 165 && newest(12, 23)[1] < 60, "${newest(12, 23)}")
        assertEquals(listOf(40, 40, 160) to listOf(200, 200, 200), newest(33, 21) to newest(30, 3))
        assertEquals(NextStep.NEW, room.next)
        assertFalse(room.busy)
        app.redesigns.load()!!.versions.last().meta.let { assertEquals(Triple("Rearranged: the sofa", "rearrange", "quick-edit"), Triple(it.prompt, it.model, it.sourceType)) }
        assertEquals(2, count("/api/credits"), "the balance is read again")
    }

    @Test fun aFailedApplyKeepsTheLayout() = world {
        furnished(); app.arrange.open(); test.runCurrent()
        drag(18 to 21, 15 to 22, 12 to 23)
        fun tried(answer: (HttpRequestData) -> Reply): String { answers["POST /api/rearrange/apply"] = answer; app.arrange.apply(); test.runCurrent(); assertEquals(Triple(true, true, false), Triple(arrange.open, arrange.canApply, room.busy)); return arrange.status }
        assertTrue("no token was used" in tried { Reply(502, """{"error":"Could not draw the new layout"}""") })
        assertTrue("a token may have been used" in tried { throw Offline })
        assertEquals("You’re out of premium tokens.", tried { Reply(402, """{"error":"No tokens remaining"}""") })
        assertEquals(1 to 1, room.versions.size to sent("clear").size)
        // The place couldn't be cleared: nothing is applied, or paid for.
        app.arrange.undo(); answers["POST /api/rearrange/clear"] = { Reply(502, "{}") }
        drag(33 to 21, 34 to 22, 35 to 24); test.advanceTimeBy(1000); test.runCurrent()
        assertEquals("Couldn’t clear the old spot yet. Apply tries again.", arrange.status)
        val before = sent("apply").size
        app.arrange.apply(); test.runCurrent()
        assertEquals(before, sent("apply").size)
        assertEquals("""[{"label":"table","loaded":true}]""", sent("clear").last()["pieces"].toString(), "the vase goes with it")
    }

    @Test fun turningNeedsA3dCopyMadeOnce() = world {
        furnished(); app.arrange.open(); test.runCurrent()
        val box = Json.parseToJsonElement(WEB_VECTORS).jsonObject.getValue("cameras").jsonArray[0].jsonObject.str("glb")
        answers["POST /api/rearrange/model"] = { Reply(429, """{"error":"You've rotated a lot of furniture today."}""") }
        drag(18 to 21, 18 to 21); app.arrange.rotate()
        assertEquals("Making a 3D copy of the sofa, about a minute. You can keep moving things." to true, arrange.status to arrange.working)
        test.runCurrent()
        assertEquals("You’ve rotated a lot of furniture today. Rotate is back tomorrow.", arrange.status)
        answers["POST /api/rearrange/model"] = { Reply(200, """{"picture":"${png(livingRoom)}","model":"data:model/gltf-binary;base64,$box"}""") }
        app.arrange.rotate(); test.runCurrent()
        sent("model").last().let { assertEquals(setOf("piece", "close", "cutout"), it.keys); assertEquals(listOf(255, 255, 255), at(it.image("cutout"), 1, 1)) }
        assertEquals(listOf(true, "Drag the ring to rotate.", "0°"), listOf(arrange.rotating, arrange.status, arrange.angle))
        val ring = assertNotNull(arrange.ring)
        // Round to the other side by its knob.
        app.arrange.touch(ring.knobX / 400, ring.knobY / 300)
        app.arrange.move((2 * ring.x - ring.knobX) / 400, (2 * ring.y - ring.knobY) / 300); app.arrange.lift(); test.runCurrent()
        assertTrue(arrange.angle in listOf("180°", "-180°") && arrange.turned && arrange.moved, arrange.angle)
        app.arrange.straighten(); test.runCurrent()
        assertEquals("0°" to false, arrange.angle to arrange.moved)
        app.arrange.turn(1); app.arrange.turn(1); test.runCurrent()
        assertEquals("30°", arrange.angle)
        answers["POST /api/rearrange/apply"] = { Reply(200, """{"images":["${png(emptied)}"]}""") }
        app.arrange.apply(); test.runCurrent()
        sent("apply").single().getValue("pieces").jsonArray.single().jsonObject.let { assertEquals(setOf("label", "loaded", "close", "turned", "whole"), it.keys) }
        // On the version it made, the same copy serves.
        assertEquals(2, room.versions.size)
        val made = sent("model").size
        app.arrange.open(); test.runCurrent(); app.arrange.pick(arrange.things.first { it.name == "Sofa" }.id); app.arrange.rotate(); test.runCurrent()
        assertEquals(made, sent("model").size)
    }

    @Test fun whoMayMoveTheFurniture() = world("off") {
        furnished()
        assertFalse(arrange.available)
        app.arrange.open(); assertFalse(arrange.open)
    }

    @Test fun movingFurnitureTakesATokenAndSomethingToMove() = world("preview") {
        answers["GET /api/credits"] = { Reply(200, """{"credits":0}""") }
        furnished()
        assertTrue(arrange.available, "a build for trying things out")
        app.arrange.open(); test.runCurrent()
        assertTrue(!arrange.open && "out of them" in room.error!!)
        assertEquals(0, sent("clear").size)
        answers["GET /api/credits"] = { Reply(200, """{"credits":1}""") }
        app.account.refresh(); test.runCurrent()
        answers["POST /api/segment"] = { Reply(200, """{"masks":[${outline("wall") { _, y -> y < 20 }}]}""") }
        app.arrange.open(); test.runCurrent()
        assertEquals(false to "Couldn’t find furniture to move in this photo.", arrange.open to room.error)
        app.account.signOut(); test.runCurrent()
        assertFalse(arrange.open)
    }

    // ── Your photo as the style ─────────────────────────────────────────────

    private fun styled(block: suspend World.() -> Unit) = rooms { answers["PUT /api/photos/*"] = { Reply(201, "{}") }; server("40x30 made"); block() }
    private fun World.refs() = posts().last().let { it.str("photo") to it["reference"]?.jsonPrimitive?.content }
    private fun sha(text: String) = "photo:" + text.encodeUtf8().sha256().hex()
    private fun World.style(bytes: String) { app.redesign.chooseStylePhoto(bytes.encodeToByteArray()); test.runCurrent() }

    @Test fun aPhotoCanBeTheStyle() = styled {
        open("40x30 a")
        app.redesign.pickStyle("from-photo"); assertNull(room.styleId, "nothing to pick yet")
        app.redesign.pickStyle("japandi")
        style("not a photo")
        assertEquals("That photo couldn’t be opened. Try another one.", room.stylePhotoProblem)
        assertEquals("japandi", room.styleId); assertFalse(room.openingStylePhoto)
        style("30x20 look")
        assertNull(room.stylePhotoProblem); assertTrue(room.matchesPhoto)
        assertContentEquals("30x20 look".encodeToByteArray(), fs.read(room.stylePhoto!!.toPath()) { readByteArray() })
        assertEquals("From your photo", room.paletteSummary)
        assertEquals("From your photo" to listOf("#787878"), room.paletteTiles.first().let { it.name to it.swatches })
        app.redesign.pickPalette("custom"); assertNotEquals("From your photo", room.paletteSummary); app.redesign.pickPalette("style")
        app.redesign.generate(); test.runCurrent()
        assertEquals("from-photo", posts().last().str("styleId"))
        assertEquals(sha("40x30 a") to sha("30x20 look"), refs())
        val meta = app.redesigns.load()!!.versions.single().meta.metadata!!
        assertEquals("Your photo", meta.str("styleName"))
        assertEquals(JsonNull, meta.getValue("shop").jsonObject.getValue("style"), "no store knows it")
        // Picked again it's cleared, and the photo stays to pick.
        app.redesign.pickStyle("from-photo"); assertNull(room.styleId); assertNotNull(room.stylePhoto)
        assertEquals("From the style", room.paletteSummary)
    }

    @Test fun anotherTakeMatchesThePhotoThatVersionHad() = styled {
        open("40x30 a"); style("30x20 one")
        app.redesign.generate(); test.runCurrent()
        val first = room.versions.single()
        assertTrue(first.canRetake)
        style("30x20 two")
        app.redesign.generate(); test.runCurrent()
        assertEquals(sha("30x20 two"), refs().second)
        app.redesign.showVersion(first.id); app.redesign.makeNext(); test.runCurrent()
        assertEquals(sha("40x30 a") to sha("30x20 one"), refs())
        // A typed change needs no second photo, but keeps the look for the sheet.
        app.redesign.setChange("a blue rug"); app.redesign.makeNext(); test.runCurrent()
        assertNull(refs().second)
        assertEquals("30x20 one", app.redesigns.run { image(load()!!.versions.last().meta.stylePhotoId!!) }!!.decodeToString())
        // Closed and opened: still chosen, still there.
        val again = launchAgain(); test.runCurrent()
        assertTrue(again.redesign.state.value.matchesPhoto); assertNotNull(again.redesign.state.value.stylePhoto)
        // Another room starts without it, and the files go.
        open("50x40 b")
        assertNull(room.stylePhoto); assertNull(room.styleId)
        assertEquals(2, fs.list("/data/redesign".toPath()).size)
    }

    @Test fun aStylePhotoTheServerLostIsSentAgain() = styled {
        open("40x30 a"); style("30x20 look")
        val ok = answers.getValue("POST /api/jobs")
        var lost = true
        answers["POST /api/jobs"] = { r ->
            if (lost) { lost = false; Reply(409, """{"error":"That photo is no longer here. Send it again.","code":"PHOTO_MISSING","ref":"${sha("30x20 look")}"}""") } else ok(r)
        }
        val room0 = { calls.count { it.method == HttpMethod.Put && it.url.encodedPath.endsWith(sha("40x30 a").substringAfter(':')) } }
        app.redesign.generate(); test.runCurrent()
        assertEquals(1, room.versions.size)
        assertEquals(1, room0(), "the room's own photo isn't sent twice")
    }

    @Test fun theBackupModelIsNotOfferedForAPhoto() = styled {
        open("40x30 a"); style("30x20 look")
        job("J1", """"status":"failed","error":{"code":"MODEL_FAILED","message":"No luck."}""")
        answers["POST /api/jobs"] = { Reply(202, """{"job":{"id":"J1","status":"running"}}""") }
        app.redesign.generate(); test.runCurrent()
        assertEquals("No luck.", room.error)
        assertTrue(room.canRetry); assertFalse(room.canTryBackup)
        app.redesign.retry(); test.runCurrent()
        assertEquals(sha("30x20 look"), refs().second)
    }

    @Test fun theDesignSheetShowsTheStylePhoto() = styled {
        open("40x30 a"); style("30x20 look")
        app.redesign.generate(); test.runCurrent()
        app.share.sheet()!!
        val (pictures, plan) = images.cards.last()
        assertEquals("30x20 look", pictures[2])
        assertTrue(plan.texts.any { it.text == "Your photo" })
        assertTrue(plan.texts.any { it.text == "The colors come from your photo." })
        assertTrue(calls.none { "/styles/" in it.url.encodedPath })
    }

    @Test fun aRoomFromTheLibraryHasNoStylePhotoToTakeAgain() = styled {
        open("40x30 a"); style("30x20 look")
        app.redesign.generate(); test.runCurrent()
        app.redesigns.update(room.photo!!.id) { r -> r.copy(versions = r.versions.map { it.copy(meta = it.meta.copy(stylePhotoId = null)) }) }
        val again = launchAgain(); test.runCurrent()
        assertFalse(again.redesign.state.value.versions.single().canRetake)
    }

    // ── Feng shui ───────────────────────────────────────────────────────────

    private val advice = """{"score":6,"scores":{"flow":7,"command":3},"summary":"Calm.","elements":{"wood":{"level":"low","score":3},"fire":{"level":"strong","score":9},"water":{"level":"low","score":2}},"suggestions":[
        {"id":"s1","title":"Swap the pillows","why":"Warmth.","priority":"medium","change":"area","instruction":"Replace the pillows with rust ones","target":"the beige pillows","box":[0.3,0.4,0.7,0.6]},
        {"id":"s2","title":"Add a plant","why":"Growth.","priority":"high","change":"room","instruction":"Add a tall fig in the corner"},
        {"id":"s3","title":"Open the windows","why":"Air.","priority":"low","change":"advice"}]}"""
    private fun advised(answer: () -> Reply = { Reply(200, advice) }, block: suspend World.() -> Unit) = shopping { answers["POST /api/feng-shui"] = { answer() }; block() }
    private val World.feng get() = app.fengShui.state.value
    private fun World.report() { app.fengShui.open(); test.runCurrent() }

    @Test fun aVersionsReportIsAskedForOnceAndKept() = advised {
        designed()
        assertEquals("Feng Shui Analysis", feng.buttonLabel)
        assertEquals(0, count("/api/feng-shui"), "only when it's asked for")
        app.fengShui.open()
        assertTrue(feng.open && feng.loading); assertEquals("Version 1", feng.subject)
        test.runCurrent()
        val body = sent(HttpMethod.Post, "/api/feng-shui").single()
        assertEquals("room-photo", body.str("analysisType"))
        // The picture its pieces were read from: nothing more to upload.
        assertEquals(sent(HttpMethod.Post, "/api/shop/pieces").single().str("image"), body.str("imageBase64"))
        val report = feng.report!!
        assertEquals(listOf("Flow" to 7, "Command position" to 3), report.measures.map { it.label to it.score })
        assertEquals("Wood and Water could use more support; Fire is well represented.", report.elementsText)
        assertEquals("Apply all to my room", feng.applyAllLabel)
        assertEquals("Feng shui 6/10", feng.buttonLabel)
        app.fengShui.close(); report()
        assertNotNull(feng.report)
        val again = launchAgain(); test.runCurrent(); again.redesign.resume(); again.fengShui.open(); test.runCurrent()
        assertEquals(6, again.fengShui.state.value.report?.score)
        assertEquals(1, count("/api/feng-shui"))
        // The photo has one of its own.
        app.fengShui.close(); app.redesign.showVersion(room.photo!!.id); test.runCurrent()
        assertEquals("Feng Shui Analysis", feng.buttonLabel)
        report(); assertEquals("Original", feng.subject); assertTrue(feng.appliesEach)
        assertEquals(2, count("/api/feng-shui"))
        assertEquals("Feng shui 6/10", feng.buttonLabel)
    }

    @Test fun oneSuggestionIsMadeAndMarked() = advised {
        designed(); report()
        val base = room.versions.last()
        app.redesign.setChange("a blue rug")
        app.redesign.setPremium(true)
        app.fengShui.apply("s3"); assertTrue(feng.open, "a habit can't be applied")
        app.fengShui.apply("s2"); test.runCurrent()
        assertFalse(feng.open)
        posts().last().let { assertEquals(listOf("edit", "Add a tall fig in the corner.", "true"), listOf("kind", "instruction", "premium").map { k -> it.str(k) }) }
        assertEquals("Feng shui: Add a plant.", room.notice)
        assertEquals("a blue rug", room.change, "their own words stay in the box")
        assertEquals("Feng Shui Analysis", feng.buttonLabel, "the new version has no report yet")
        app.redesign.showVersion(base.id); test.runCurrent(); report()
        assertEquals(listOf(false, true, false), feng.report!!.suggestions.map { it.applied })
        app.redesign.setPremium(false)
        app.fengShui.apply("s1"); test.runCurrent()
        posts().last().let {
            assertEquals(listOf("region", "change", "the beige pillows"), listOf("kind", "mode", "target").map { k -> it.str(k) })
            assertEquals("Replace the pillows with rust ones. Match the room's lighting and perspective.", it.str("instruction"))
            assertTrue("marked" in it)
        }
        assertEquals(0, count("/api/identify-region"))
        assertEquals(3, room.versions.size)
        app.redesign.showVersion(base.id); test.runCurrent(); report()
        assertEquals(listOf(true, true, false), feng.report!!.suggestions.map { it.applied })
        assertEquals(1, count("/api/feng-shui"))
    }

    @Test fun aFailedSuggestionIsMarkedOnlyOnceItWorks() = advised {
        designed(); report()
        val base = room.versions.last()
        val was = answers.getValue("POST /api/jobs")
        job("J2", """"status":"failed","error":{"code":"MODEL_FAILED","message":"x"}""")
        answers["POST /api/jobs"] = { Reply(202, """{"job":{"id":"J2","status":"running"}}""") }
        app.fengShui.apply("s2"); test.runCurrent()
        assertEquals("The image model couldn’t make that change. Try again, or use Premium.", room.error)
        report(); assertTrue(feng.report!!.suggestions.none { it.applied }); app.fengShui.close()
        answers["POST /api/jobs"] = was
        app.redesign.retry(); test.runCurrent()
        assertEquals("Feng shui: Add a plant.", room.notice)
        app.redesign.showVersion(base.id); test.runCurrent(); report()
        assertTrue(feng.report!!.suggestions[1].applied)
    }

    @Test fun allOfItIsAppliedToThePhotoBeforeAnythingIsMade() = advised {
        open("40x30 a"); report()
        assertEquals("Your photo", feng.subject); assertEquals(room.photo!!.path, feng.photo)
        assertFalse(feng.appliesEach); assertEquals("Apply feng shui to my room", feng.applyAllLabel)
        app.fengShui.applyAll()
        assertEquals("Applying feng shui to your room…", room.makingTitle)
        test.runCurrent()
        posts().single().let {
            assertEquals("feng-shui", it.str("kind"))
            assertEquals(3, it.getValue("report").jsonObject.getValue("suggestions").jsonArray.size)
        }
        assertEquals("Feng shui applied: Add a plant; Swap the pillows.", room.notice)
        assertEquals(1, room.versions.size)
        assertEquals(NextStep.NEW, room.next, "as on the web, it isn't another take of a report")
        // The photo keeps its report on the results.
        app.redesign.showVersion(room.photo!!.id); test.runCurrent()
        assertEquals("Feng shui 6/10", feng.buttonLabel)
    }

    @Test fun aReportGoesWithTheRoom() = advised {
        fun meta(m: HttpMethod, path: String) = sent(m, path).last().getValue("versions").jsonArray[0].jsonObject.getValue("meta").jsonObject
        designed(); save()
        assertFalse("fengShui" in meta(HttpMethod.Post, "/api/rooms"))
        report()
        assertEquals("6", meta(HttpMethod.Patch, "/api/rooms/r1").getValue("fengShui").jsonObject.str("score"))
        app.fengShui.apply("s2"); test.runCurrent()
        val ideas = meta(HttpMethod.Patch, "/api/rooms/r1").getValue("fengShui").jsonObject.getValue("suggestions").jsonArray
        assertEquals("true", ideas[1].jsonObject.str("applied"))
        assertEquals(1, sent(HttpMethod.Patch, "/api/rooms/r1").last().getValue("versions").jsonArray.size, "the new version isn't saved unasked")
    }

    @Test fun aReportThatFailsCanBeAskedForAgain() {
        var reply = Reply(502, """{"error":"Could not read this room. Try again, or try another photo."}""")
        advised({ reply }) {
            designed(); report()
            assertEquals("Could not read this room. Try again, or try another photo.", feng.error)
            assertFalse(feng.loading); assertNull(feng.applyAllLabel)
            reply = Reply(200, """{"summary":"no score"}""")
            app.fengShui.ask(); test.runCurrent()
            assertEquals("Could not read this room. Try again, or try another photo.", feng.error)
            reply = Reply(200, """{"score":9,"summary":"Lovely."}""")
            app.fengShui.ask(); test.runCurrent()
            assertNull(feng.error); assertNull(feng.applyAllLabel)
            assertEquals("Your room has good feng shui! No major changes suggested.", feng.report!!.praise)
        }
    }

    @Test fun aClosedReportStillArrivesAndNeverOnAnotherPicture() = advised {
        designed()
        app.fengShui.open(); app.fengShui.close()
        app.redesign.showVersion(room.photo!!.id); app.fengShui.open()
        test.runCurrent()
        assertEquals("Original", feng.subject)
        assertEquals(2, count("/api/feng-shui"))
        app.fengShui.close(); app.redesign.showLatest(); test.runCurrent()
        assertEquals("Feng shui 6/10", feng.buttonLabel)
        // Another room: this one's report goes.
        report(); open("50x40 b")
        assertFalse(feng.open); assertNull(feng.report)
    }

    @Test fun aReportNeedsAnAccount() = world {
        open(); app.fengShui.open(); test.runCurrent()
        assertTrue(feng.needsSignIn && feng.open && !feng.loading)
        assertEquals(0, count("/api/feng-shui"))
    }

    // ── Upscale, Shop this look, the design sheet ───────────────────────────

    private val shops = """{"enabled":true,"retailers":[{"id":"amazon","amazonTag":"d-20"},{"id":"ikea"}]}"""
    private val seen = """{"pieces":[{"type":"sofa","description":"grey linen sofa","x":0.5,"y":0.5,"box":[0.3,0.4,0.7,0.6]},{"type":"rug","description":"jute rug","x":0.5,"y":0.8,"box":null}]}"""
    private fun shopping(pieces: String? = seen, block: suspend World.() -> Unit) = runTest {
        World(this, shop = shops).also { w ->
            w.account()
            w.answers["GET /api/config"] = { Reply(200, """{"supabaseUrl":"https://supa.test","supabaseAnonKey":"anon","jobsEnabled":true,"roomsEnabled":true,"shop":$shops}""") }
            w.answers["POST /api/shop/pieces"] = { if (pieces == null) Reply(503, """{"error":"Not available"}""") else Reply(200, pieces) }
            w.answers["PUT /api/photos/*"] = { Reply(201, "{}") }
            w.answers["PATCH /api/rooms/r1"] = { r -> Reply(200, """{"id":"r1","name":"${r.json()["name"]?.jsonPrimitive?.content ?: "?"}"}""") }
            runCurrent(); w.signIn(); w.server(picture = "40x30 made")
        }.block()
    }
    private val World.shop get() = app.shop.state.value
    private fun World.designed() { open("40x30 a"); app.redesign.pickStyle("japandi"); app.redesign.toggleItem("sofa"); app.redesign.pickApproach(Approach.ADD); app.redesign.generate(); test.runCurrent() }

    @Test fun aVersionListsWhatIsInItOnce() = shopping {
        assertNull(shop.list)
        designed()
        val list = shop.list!!
        assertEquals("2 pieces", list.count)
        assertTrue(list.fromPicture)
        assertEquals("https://www.amazon.com/s?k=grey%20linen%20sofa&tag=d-20", list.rows[0].links[0].url)
        assertNotNull(shop.disclosure)
        // What went is small, and it isn't asked again: not on going back to it, nor after a restart.
        val sent = sent(HttpMethod.Post, "/api/shop/pieces").single().str("image")
        assertTrue(sent.startsWith("photo:"))
        app.redesign.showVersion(room.photo!!.id); test.runCurrent()
        assertNull(shop.list); assertTrue(shop.pieces.isEmpty())
        app.redesign.showLatest(); test.runCurrent()
        assertEquals(2, shop.pieces.size)
        val again = launchAgain(); test.runCurrent(); again.redesign.resume(); test.runCurrent()
        assertEquals(2, again.shop.state.value.pieces.size)
        assertEquals(1, count("/api/shop/pieces"))
        // A number on the picture opens the list at its row.
        app.shop.pick(2); app.shop.shopPiece()
        assertEquals("piece-2" to true, shop.pickedRow to shop.open)
        app.shop.close(); assertFalse(shop.open)
    }

    @Test fun withoutAnAnswerTheListIsFromTheChoices() = shopping(pieces = null) {
        designed()
        assertEquals(listOf("japandi sofa"), shop.list!!.rows.map { it.query })
        assertTrue(shop.pieces.isEmpty() && !shop.list!!.fromPicture)
        app.redesign.showVersion(room.photo!!.id); test.runCurrent(); app.redesign.showLatest(); test.runCurrent()
        assertEquals(1, count("/api/shop/pieces"))
    }

    @Test fun aPieceIsSwappedKeptOrRemovedByName() = shopping {
        designed()
        val base = room.versions.last()
        val at = posts().size
        app.shop.pick(1); app.shop.startChange(PieceChange.SWAP)
        assertEquals("Swap the sofa for", shop.menu!!.prompt)
        app.shop.swapFor(shop.menu!!.ideas.first()); test.runCurrent()
        posts()[at].let {
            assertEquals("region change the grey linen sofa", listOf("kind", "mode", "target").joinToString(" ") { k -> it.str(k) })
            assertTrue(it.str("instruction").startsWith("Replace the grey linen sofa with a more modern sofa."))
            assertTrue("marked" in it)
        }
        assertEquals(0, count("/api/identify-region"))
        assertNull(shop.menu)
        assertEquals(2, room.versions.size)
        // Kept: named, and everything the model did stays, box or not.
        app.redesign.showVersion(base.id); test.runCurrent()
        app.shop.pick(1); app.shop.startChange(PieceChange.KEEP)
        app.shop.apply(); assertNotNull(shop.menu)
        app.shop.setWords("make it Scandinavian"); app.shop.apply(); test.runCurrent()
        posts()[at + 1].let { assertEquals("keep" to "the grey linen sofa", it.str("mode") to it.str("target")); assertFalse("marked" in it) }
        assertEquals(pixel(room.versions.last(), 2, 2), pixel(room.versions.last(), 20, 15))
        app.redesign.showVersion(base.id); test.runCurrent()
        app.shop.pick(1); app.shop.remove(); test.runCurrent()
        assertEquals("erase", posts()[at + 2].str("kind"))
        assertEquals(4, room.versions.size)
    }

    @Test fun aFailedSwapCanBeTriedAgain() = shopping {
        designed()
        job("J2", """"status":"failed","error":{"code":"MODEL_FAILED","message":"x"}""")
        val was = answers.getValue("POST /api/jobs")
        answers["POST /api/jobs"] = { Reply(202, """{"job":{"id":"J2","status":"running"}}""") }
        app.shop.pick(1); app.shop.startChange(PieceChange.SWAP); app.shop.swapFor("a daybed"); test.runCurrent()
        assertTrue(room.canRetry); assertEquals(1, room.versions.size); assertFalse(app.area.state.value.open)
        answers["POST /api/jobs"] = was
        app.redesign.retry(); test.runCurrent()
        assertEquals(2, room.versions.size)
        assertEquals("the grey linen sofa", posts().last().str("target"))
    }

    @Test fun thePiecesNameTheRoomAndGoWithIt() = shopping {
        designed(); save()
        assertEquals("Living room", sent(HttpMethod.Post, "/api/rooms").single().str("name"))
        val meta = sent(HttpMethod.Post, "/api/rooms").single().getValue("versions").jsonArray[0].jsonObject.getValue("meta").jsonObject
        assertEquals(2, meta.getValue("pieces").jsonArray.size)
    }

    @Test fun piecesThatComeLateRenameARoomNamedByTheDay() = shopping {
        answers["POST /api/shop/pieces"] = { Reply(503, "{}") }
        designed(); save()
        assertTrue(room.name!!.startsWith("Room, "))
        answers["POST /api/shop/pieces"] = { Reply(200, seen) }
        val id = room.versions.last().id
        val again = launchAgain(); test.runCurrent(); again.redesign.resume(); test.runCurrent()
        val patch = sent(HttpMethod.Patch, calls.last { it.method == HttpMethod.Patch }.url.encodedPath).last()
        assertEquals("Living room" to "true", patch.str("name") to patch.str("autoName"))
        assertEquals(2, patch.getValue("versions").jsonArray[0].jsonObject.getValue("meta").jsonObject.getValue("pieces").jsonArray.size)
        assertEquals("Living room", again.redesign.state.value.name)
        assertEquals(id, again.redesign.state.value.versions.last().id)
    }

    @Test fun aVersionIsMadeHdInItsPlace() = shopping {
        designed()
        val before = room.versions.last()
        assertEquals("Upscale", room.upscaleLabel)
        server(picture = "2400x1800 sharp")
        app.redesign.upscale()
        assertEquals("Upscaling Version 1 to HD", room.upscaleDescription)
        assertFalse(room.canUpscale)
        test.runCurrent()
        posts().last().let { assertEquals("upscale", it.str("kind")); assertTrue(it.str("photo").startsWith("job:")) }
        val after = room.versions.single()
        assertEquals(before.id, after.id)
        assertNotEquals(before.path, after.path, "a new file, so nothing shows the old picture for it")
        assertFalse(fs.exists(before.path.toPath()))
        assertEquals("2400x1800 sharp 1", fs.read(after.path.toPath()) { readUtf8() })
        assertEquals("HD", room.upscaleLabel); assertFalse(room.canUpscale)
        assertEquals("Version 1 is in HD now. Save keeps it at full size.", room.notice)
        assertEquals(1, count("/api/shop/pieces"), "the same pieces")
        // Saved as it is now, from the server's copy of it.
        save()
        assertTrue(sent(HttpMethod.Post, "/api/designs").last().str("imageUrl").startsWith("job:"))
        assertEquals("true", sent(HttpMethod.Post, "/api/rooms").last().getValue("versions").jsonArray[0].jsonObject.getValue("meta").jsonObject.str("hd"))
    }

    @Test fun aFailedUpscaleChangesNothing() = shopping {
        designed()
        val before = room.versions
        answers["POST /api/jobs"] = { Reply(429, """{"error":"x"}""") }
        app.redesign.upscale(); test.runCurrent()
        assertEquals("Too many requests just now. Try again in a few minutes.", room.error)
        assertEquals(before, room.versions); assertTrue(room.canUpscale)
        // Another room meanwhile: it isn't for that one.
        server(done = false); app.redesign.upscale(); test.runCurrent()
        open("50x40 b")
        assertNull(room.upscalingId); assertNull(room.error)
    }

    @Test fun aPictureEnlargedToFitThePhotoCanStillBeUpscaled() = shopping {
        server(picture = "1184x864 made")
        open("2048x1536 a"); app.redesign.pickApproach(Approach.ADD); app.redesign.generate(); test.runCurrent()
        assertEquals("2048x1536 framed", fs.read(room.versions.last().path.toPath()) { readUtf8() })
        assertEquals("Upscale", room.upscaleLabel)
        server(picture = "2300x1728 sharp"); app.redesign.upscale(); test.runCurrent()
        assertEquals("HD", room.upscaleLabel)
        // One the model drew this large needs nothing.
        server(picture = "2048x1536 made"); app.redesign.generate(); test.runCurrent()
        assertEquals("HD", room.upscaleLabel)
    }

    @Test fun theDesignSheetIsMadeOnThePhone() = shopping {
        designed()
        val asked = calls.size
        val path = app.share.sheet()!!
        assertTrue(path.endsWith("/Living room.pdf"), path)
        val (pictures, plan) = images.cards.last()
        assertEquals(listOf("40x30 a", "40x30 made 1", "400x225 japandi"), pictures)
        val words = plan.texts.map { it.text }
        assertTrue(words.containsAll(listOf("Japandi", "Grey linen sofa", "Jute rug", "Amazon", "IKEA", "From the style", "web.test")), "$words")
        val pdf = fs.read(path.toPath()) { readByteArray() }.decodeToString()
        assertTrue(pdf.startsWith("%PDF-1.4"))
        assertEquals(5, Regex("/Subtype /Link").findAll(pdf).count(), "two stores a piece, and the site")
        assertEquals(asked, calls.size, "it all came with the app or was made here")
    }

    @Test fun paintingATappedWallWaitsForItsExactEdges() = world {
        signIn(); livingRoom()
        // The model paints the marked wall in the key color.
        answers["POST /api/paint-outline"] = { r ->
            assertEquals("1536x1024" to "green", r.json().str("size") to r.json().str("key"))
            Reply(200, """{"image":"data:image/png;base64,${scene { x, y -> if (wallOnly(x, y)) listOf(20, 220, 25) else if (sofa(x, y)) listOf(180, 40, 40) else listOf(120, 90, 60) }.toByteString().base64()}"}""")
        }
        tap(5, 5); app.area.toggle(AreaPanel.PAINT); app.area.pickColor("#3E5245")
        assertTrue("one of today’s free designs" in area.note)
        test.advanceTimeBy(1000); test.runCurrent()
        assertEquals("Edges fitted exactly.", area.note)
        app.area.paint(); test.advanceTimeBy(1000); test.runCurrent()
        assertEquals(1, count("/api/paint-outline"))
        assertEquals(listOf(180, 40, 40) to listOf(120, 90, 60), newest(18, 20) to newest(38, 28))
        assertTrue(newest(5, 5) != listOf(200, 200, 200) && newest(5, 5).let { it[1] - it[0] < 60 }, "painted, and not in the key color")
        // Out of free designs: said, and the selection is painted as it is only when asked again.
        answers["POST /api/paint-outline"] = { Reply(429, """{"error":"You've used today's 5 free designs.","code":"DAILY_FREE_LIMIT"}""") }
        app.area.open(); test.advanceTimeBy(500); test.runCurrent()
        tap(5, 5); app.area.toggle(AreaPanel.PAINT); app.area.pickColor("#F2EFE8"); app.area.paint(); test.advanceTimeBy(1000); test.runCurrent()
        assertEquals(listOf(true, 1, "You've used today's 5 free designs.", "Paint as selected"), listOf(area.open, room.versions.size, area.note, area.paintLabel))
        app.area.paint(); test.advanceTimeBy(1000); test.runCurrent()
        assertEquals(2, room.versions.size)
    }

    // ── Woodworking ─────────────────────────────────────────────────────────

    private val World.wood get() = app.builds.state.value

    private fun building(block: suspend World.() -> Unit) = world {
        answers["GET /api/woodworking-projects"] = { Reply(200, """{"projects":[{"id":"b1","name":"Bench","updated_at":"2026-01-02T10:00:00Z"}]}""") }
        signIn()
        app.builds.refresh(); test.runCurrent()
        block()
    }

    @Test fun boardsAreSavedAndOpenedLikeTheWeb() = building {
        assertEquals(listOf("Bench"), wood.saved?.map { it.name })
        app.builds.new(); app.builds.size(400.0, 600.0)
        assertTrue(wood.editing && wood.empty)
        app.builds.add(null); app.builds.add(app.builds.lumber("dimensional").first { it.id == "2x4" })
        assertEquals(listOf("24 × 6 × 0.75", "96 × 3.50 × 1.50"), wood.cuts.map { it.size })
        assertEquals(listOf("2×4", "96", "3.5", "1.5"), wood.picked!!.run { listOf(title, length, width, thickness) })
        app.builds.resize("28 5/8", "", null)
        assertEquals(listOf("28.625", "3.5"), wood.picked!!.run { listOf(length, width) })
        app.builds.angle(null, "45", null)
        assertEquals("45", wood.picked!!.turnY)

        val sent = mutableListOf<JsonObject>()
        answers["POST /api/woodworking-projects"] = { sent += it.json(); Reply(500, """{"error":"No."}""") }
        app.builds.save(); assertEquals("Untitled project", wood.ask?.field)
        app.builds.answer("Desk"); test.runCurrent()
        assertEquals("Couldn’t save your project" to true, wood.ask?.title to wood.unsaved)
        answers["POST /api/woodworking-projects"] = { sent += it.json(); Reply(201, """{"id":"b2","name":"Desk","updated_at":"2026-01-03T10:00:00Z"}""") }
        app.builds.answer(); test.runCurrent()
        assertEquals("Project saved." to false, wood.said to wood.unsaved)
        assertEquals(sent[0], sent[1])
        val board = sent[1]["state"]!!.jsonObject["boards"]!!.jsonArray[1].jsonObject
        assertEquals(setOf("id", "length", "width", "thickness", "color", "orientation", "x", "y", "z", "rotationX", "rotationY", "rotationZ"), board.keys)

        // Saved again, it's put over itself; deleted elsewhere, it's kept as a new one.
        app.builds.turn(15.0, WoodAxis.Y)
        answers["PUT /api/woodworking-projects/b2"] = { Reply(404, """{"error":"Not found"}""") }
        app.builds.save(); test.runCurrent()
        assertEquals(3 to false, sent.size to wood.unsaved)
        app.builds.close()

        // The app closed and opened again.
        test.advanceTimeBy(1000); test.runCurrent()
        val again = launchAgain(); test.runCurrent()
        assertEquals("Desk" to 2, again.builds.state.value.run { working to boards.size })

        // A project from the web, by way of the question about changes.
        app.builds.pickAll(); app.builds.deletePicked(); app.builds.add(null)
        answers["GET /api/woodworking-projects/b1"] = { Reply(200, """{"id":"b1","name":"Bench","state":{"version":4,"boards":[{"id":7,"length":48,"width":12,"thickness":1,"color":"#8b5a2b","orientation":"edge","x":1,"y":6,"z":2,"rotationX":0,"rotationY":0.5,"rotationZ":0}],"selectedIds":[]}}""") }
        app.builds.open("b1"); assertEquals("Unsaved changes", wood.ask?.title)
        app.builds.answer(); test.runCurrent()
        assertEquals(listOf("Bench", "Opened “Bench”.", 1, false), listOf(wood.name, wood.said, wood.boards.size, wood.unsaved))
    }

    @Test fun cutsAndFilesComeFromTheBoards() = building {
        app.builds.new(); app.builds.size(400.0, 600.0)
        app.builds.openCuts(); assertEquals("Add boards to the project first." to null, wood.said to wood.cutPlan)
        app.builds.exportCsv(); assertEquals("Nothing to export yet. Add a board first.", wood.said)
        app.builds.add(app.builds.lumber("dimensional").first { it.id == "1x4" })
        app.builds.resize("30", null, null)
        app.builds.repeat("4", "6", WoodAxis.X)
        assertEquals("4 boards selected" to listOf(4), wood.picked!!.title to wood.cuts.map { it.count })
        app.builds.repeat("one", "6", WoodAxis.X); assertEquals("Enter how many you want in all, 2 or more.", wood.said)
        app.builds.openCuts()
        assertEquals(listOf("1×4", "2 × 96″ stock"), wood.cutPlan!!.groups.single().run { listOf(name, line) })
        app.builds.cut("a lot", "96"); assertEquals("Enter the saw kerf in inches, such as 0.125.", wood.said)
        app.builds.exportCsv(); test.runCurrent()
        assertTrue(fs.read(wood.file!!.toPath()) { readUtf8() }.startsWith("Qty,Length (in)"))
        assertTrue(Regex("cut-list-\\d{4}-\\d\\d-\\d\\d\\.csv").matches(wood.file!!.toPath().name), wood.file)
        app.builds.shared(); app.builds.exportPng(); test.runCurrent()
        assertTrue(fs.read(wood.file!!.toPath()) { readByteString() }.utf8().startsWith("1200x1800 px"))
        // Someone else's phone now: nothing of it stays.
        app.account.signOut(); test.advanceTimeBy(1000); test.runCurrent()
        assertTrue(wood.empty && wood.working == null && wood.saved == null)
        assertTrue(fs.allPaths.none { it.name == "wood.json" || "builds" in it.segments })
    }

    // ── Floor plans ─────────────────────────────────────────────────────────

    private val World.plan get() = app.plans.state.value
    private val World.render get() = app.rooms.state.value
    private fun World.wait(ms: Long = 1000) { test.advanceTimeBy(ms); test.runCurrent() }
    private fun World.drag(x1: Int, y1: Int, x2: Int, y2: Int) = app.plans.run { press(x1.toDouble(), y1.toDouble()); moveTo((x1 + x2) / 2.0, (y1 + y2) / 2.0); moveTo(x2.toDouble(), y2.toDouble()); lift(x2.toDouble(), y2.toDouble()) }
    private fun World.touch(x: Int, y: Int) = app.plans.run { press(x.toDouble(), y.toDouble()); lift(x.toDouble(), y.toDouble()) }

    /** Signed in with a subscription, and an empty plan open: 500 points to 50 feet. */
    private fun planning(full: Boolean = true, block: suspend World.() -> Unit) = world {
        if (full) answers["GET /api/subscription/usage"] = { Reply(200, """{"active":true,"used":1,"limit":50,"remaining":49}""") }
        answers["GET /api/layouts"] = { Reply(200, """{"layouts":[]}""") }
        signIn()
        app.plans.refresh(); test.runCurrent()
        app.plans.new(); app.plans.size(500.0, 500.0)
        block()
    }

    @Test fun aFloorIn3D() = planning {
        app.plans.open3d()
        assertEquals(0 to "Draw a room and it appears here.", plan.scene?.mesh?.count to plan.hint)
        app.plans.close3d(); assertNull(plan.scene)
        app.plans.use(PlanTool.ROOM)
        drag(100, 100, 300, 260)
        wait(); val before = listOf(plan.zoom, plan.panX, plan.panY)
        app.plans.open3d()
        val first = plan.scene!!
        assertTrue(first.mesh.count > 100 && !first.ground && plan.described.startsWith("3D view."))
        // A finger turns it and draws nothing; a second one takes that back, and moves and zooms.
        drag(100, 100, 130, 100)
        val turned = plan.scene!!
        assertFalse(turned.camera.contentEquals(first.camera))
        assertEquals("Floor plan with 4 walls, 1 room and 0 pieces of furniture", plan.described.removePrefix("3D view. "))
        app.plans.press(100.0, 100.0); app.plans.moveTo(200.0, 150.0); app.plans.takeBack()
        assertContentEquals(turned.camera, plan.scene!!.camera)
        app.plans.pinch(1.5, 200.0, 200.0, 10.0, 0.0); assertFalse(turned.camera.contentEquals(plan.scene!!.camera))
        app.plans.zoomIn(); app.plans.zoomOut()
        // Left as it was turned when the view changes shape, until it's all wanted.
        app.plans.size(400.0, 500.0); assertEquals(400.0, plan.scene!!.width)
        app.plans.size(500.0, 500.0); app.plans.fit(); assertContentEquals(first.camera, plan.scene!!.camera)
        // It follows the plan.
        app.plans.undo(); assertEquals(0, plan.scene!!.mesh.count)
        app.plans.redo(); assertEquals(first.mesh.count, plan.scene!!.mesh.count)
        app.plans.addFloor(true); assertEquals("2nd floor", plan.floorLabel); assertTrue(plan.scene != null)
        // They're all shown until one is picked, and whichever is being drawn it's the same house.
        assertEquals(Triple(true, "All floors", "3D view of all 2 floors"), Triple(plan.allFloors, plan.shownLabel, plan.described))
        val house = plan.scene!!
        assertTrue(house.mesh.count > first.mesh.count)
        app.plans.showFloor(plan.floors.first().id); assertEquals(false to "2nd floor", plan.allFloors to plan.shownLabel)
        assertTrue(plan.scene!!.mesh.count < house.mesh.count)
        app.plans.showAllFloors(); assertTrue(plan.allFloors); assertEquals(house.mesh.count, plan.scene!!.mesh.count); assertContentEquals(house.camera, plan.scene!!.camera)
        app.plans.close3d(); assertEquals(false to "2nd floor", plan.allFloors to plan.shownLabel); app.plans.open3d(); assertTrue(plan.allFloors)
        // What's picked is worked on in the plan, which is where it was.
        app.plans.showFloor(plan.floors.last().id)
        app.plans.close3d(); assertEquals(before, listOf(plan.zoom, plan.panX, plan.panY))
        app.plans.open3d(); app.plans.selectAll(); assertTrue(plan.scene == null && plan.picked != null)
        app.plans.open3d(); assertTrue(plan.scene != null && plan.picked == null)
        app.plans.close(); assertNull(plan.scene)
    }

    @Test fun walkingThrough() = planning {
        app.plans.open3d(); app.plans.walk(still = true)
        assertEquals(false to false, plan.canWalk to plan.walking)
        app.plans.close3d()
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260); wait()
        app.plans.open3d()
        val above = plan.scene!!
        app.plans.walk(still = true)
        assertTrue(plan.walking && plan.canWalk && plan.hint.startsWith("Drag to look around"))
        assertEquals(listOf("Room") to "Room", plan.walkRooms.map { it.name } to plan.walkLabel)
        assertEquals("Walking through the floor plan: Room", plan.described)
        fun seen() = plan.scene!!.camera.toList()
        // A finger looks around; one that hardly moves is a tap, which walks to the floor there.
        val start = seen()
        drag(100, 100, 160, 100); val looked = seen(); assertNotEquals(start, looked)
        app.plans.press(100.0, 100.0); app.plans.moveTo(180.0, 150.0); app.plans.takeBack(); assertEquals(looked, seen())
        app.plans.fit(); assertEquals(start, seen())
        app.plans.press(plan.scene!!.width / 2, plan.scene!!.height * 0.8); app.plans.lift(plan.scene!!.width / 2, plan.scene!!.height * 0.8)
        assertNotEquals(start, seen()); assertEquals("", plan.hint)
        // One step and back is where it was, and walls stop it.
        val here = seen(); app.plans.zoomIn(); assertNotEquals(here, seen())
        repeat(50) { app.plans.zoomIn() }; val wall = seen(); app.plans.zoomIn(); assertEquals(wall, seen()); assertEquals("Room", plan.walkLabel)
        app.plans.pinch(0.8, 100.0, 100.0, 0.0, 0.0); assertNotEquals(wall, seen())
        app.plans.walkTo(plan.walkRooms.single().key); assertEquals(start, seen())
        // It stays put as the view changes shape, and picks up on another floor.
        app.plans.size(400.0, 500.0); assertEquals(400.0, plan.scene!!.width); app.plans.size(500.0, 500.0); assertEquals(start, seen())
        app.plans.leaveWalk(); assertFalse(plan.walking); assertTrue(plan.walkRooms.isEmpty()); assertEquals(above.mesh.count, plan.scene!!.mesh.count)
        app.plans.addFloor(true); assertTrue(plan.allFloors)
        app.plans.walk(still = true); assertEquals(false to "2nd floor", plan.allFloors to plan.shownLabel)
        assertEquals("Walking through 2nd floor: Room", plan.described)
        app.plans.showFloor(plan.floors.last().id); assertTrue(plan.walking); assertEquals("Walking through 1st floor: Room", plan.described)
        // Without a room left there's nothing to walk through.
        app.plans.undo(); app.plans.undo(); app.plans.undo()
        assertFalse(plan.walking)
        app.plans.redo(); app.plans.redo(); app.plans.redo(); app.plans.leaveWalk()
        // Gliding there takes a moment, and leaving stops it.
        app.plans.walk(still = false); val from = seen()
        app.plans.zoomIn(); assertEquals(from, seen()); wait(); assertNotEquals(from, seen())
        app.plans.zoomOut(); app.plans.leaveWalk(); wait(); assertTrue(plan.scene != null && !plan.walking)
        app.plans.walk(still = true); app.plans.close3d(); assertTrue(!plan.walking && plan.scene == null)
        app.plans.walk(still = true); assertTrue(plan.walking); app.plans.selectAll(); assertTrue(!plan.walking && plan.picked != null)
    }

    /** Where the dot for someone walking is and the way it looks, in the view's points. */
    private fun mark(plan: PlanState): Triple<Double, Double, Double>? {
        val i = plan.over.indexOfFirst { it is PlanPath && it.fill == 0x4D4F46E5L }
        if (i < 0) return null
        val dot = plan.over[i + 1] as PlanPath
        val cone = plan.over[i] as PlanPath
        assertEquals(0xFF4F46E5 to 0xFFFFFFFF, dot.fill to dot.stroke)
        fun on(x: Double, y: Double) = x * plan.zoom + plan.panX to y * plan.zoom + plan.panY
        // The dot starts at its right, and the cone ends where they stand.
        val end = cone.steps.size - 3
        val (x, y) = on(cone.steps[end], cone.steps[end + 1])
        val (right, level) = on(dot.steps[1], dot.steps[2])
        assertEquals(8.0, right - x, 1e-6); assertEquals(y, level, 1e-6)
        val (ax, ay) = on(cone.steps[1], cone.steps[2]); val (bx, by) = on(cone.steps[end - 3], cone.steps[end - 2])
        return Triple(x, y, atan2((ay + by) / 2 - y, (ax + bx) / 2 - x))
    }

    @Test fun whereSomeoneWalksIsMarkedOnThePlan() = planning {
        fun mark() = mark(plan)
        fun seen() = plan.scene!!.camera.toList()
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260); wait()
        assertNull(mark())
        // Seeing it from above is not being in it.
        app.plans.open3d(); app.plans.close3d(); assertNull(mark())
        app.plans.walk(still = true); drag(100, 100, 160, 100); app.plans.zoomIn(); app.plans.zoomIn()
        val there = seen()
        app.plans.close3d()
        val (x, y, way) = mark()!!
        assertTrue(x in 100.0..300.0 && y in 100.0..260.0, "$x $y")
        assertTrue(plan.described.endsWith("Where you were walking is marked: Room"), plan.described)
        // It's no change to the plan, nor in its files.
        val undo = plan.canUndo
        // Walking goes on from there, and a step ahead is one the way it points.
        app.plans.walk(still = true); assertEquals(there, seen())
        assertTrue(plan.hint.startsWith("Drag to look around"))
        app.plans.zoomOut(); app.plans.close3d()
        val back = mark()!!
        assertEquals(way, back.third, 1e-6)
        assertEquals(way, atan2(y - back.second, x - back.first), 1e-6)
        assertEquals(undo, plan.canUndo)
        // As big at any zoom, and on the same spot.
        app.plans.zoomIn(); assertNotNull(mark()); app.plans.zoomOut()
        assertEquals(back.first, mark()!!.first, 1e-6)
        // From above it's kept too.
        app.plans.walk(still = true); app.plans.leaveWalk(); app.plans.close3d(); assertEquals(back.first, mark()!!.first, 1e-6)
        // On its own floor only, and a room gone takes it away until it's back.
        app.plans.addFloor(true); assertNull(mark())
        app.plans.walk(still = true); app.plans.close3d(); assertNotNull(mark())
        app.plans.showFloor(plan.floors.last().id); assertNull(mark())
        app.plans.showFloor(plan.floors.first().id); assertNotNull(mark())
        app.plans.clearAll(); app.plans.answer(); assertNull(mark()); assertFalse("marked" in plan.described)
        app.plans.undo(); assertNotNull(mark())
        // Going to another floor while walking starts there afresh, and it's the last place that's marked.
        app.plans.walk(still = true); app.plans.showFloor(plan.floors.last().id); app.plans.close3d()
        assertNotNull(mark())
        app.plans.showFloor(plan.floors.first().id); assertNull(mark())
        // Out of the plan and back in, they've left.
        app.plans.showFloor(plan.floors.last().id); app.plans.close(); assertNull(mark())
    }

    @Test fun aTappedRoomCanBeStoodIn() = planning {
        fun tap(x: Double, y: Double) { app.plans.press(x, y); app.plans.lift(x, y); wait() }
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260); wait(); drag(300, 100, 420, 260); wait()
        app.plans.use(PlanTool.SELECT); app.plans.letGo()
        assertEquals(2 to false, plan.described.substringAfter("walls, ").substringBefore(" room").toInt() to plan.canStand)
        app.plans.standHere(); assertNull(mark(plan))
        // Never having walked, a tap on a room and one on the button is all it takes.
        val before = plan.canUndo to plan.unsaved
        tap(200.0, 140.0); assertTrue(plan.canStand); app.plans.standHere()
        val (x, y, _) = mark(plan)!!
        assertTrue(x in 100.0..300.0 && y in 100.0..260.0, "$x $y")
        assertTrue(plan.marked && plan.hint.startsWith("Drag the dot")); assertEquals("Unnamed room", plan.room)
        assertEquals(before, plan.canUndo to plan.unsaved)
        // Already in there, it isn't offered: that would undo where they've dragged it.
        assertFalse(plan.canStand)
        tap(360.0, 140.0); assertTrue(plan.canStand); app.plans.standHere(); assertTrue(mark(plan)!!.first in 300.0..420.0)
        tap(200.0, 140.0); assertTrue(plan.canStand)
        // It's where walking into that room starts.
        app.plans.standHere(); app.plans.walk(still = true); val seen = plan.scene!!.camera.toList()
        app.plans.walkTo(plan.walkRoom); assertEquals(seen, plan.scene!!.camera.toList()); app.plans.close3d()
        // Zoomed in on one end of the room, what's marked is brought onto the screen.
        for (way in listOf(-600.0, 600.0)) {
            app.plans.fit(); app.plans.letGo(); tap(mark(plan)!!.first + if (mark(plan)!!.first > 250) 0.0 else 1.0, mark(plan)!!.second)
            if (!plan.canStand) { val other = listOf(130.0 to 180.0, 400.0 to 180.0).first { (a, _) -> tap(a, 180.0); plan.canStand }; assertNotNull(other) }
            app.plans.pinch(3.0, 250.0, 180.0, 0.0, 0.0); app.plans.pinch(1.0, 250.0, 180.0, way, way); app.plans.standHere()
            mark(plan)!!.let { (a, b, _) -> assertTrue(a in 55.0..445.0 && b in 55.0..357.0, "$way $a $b") }
        }
    }

    @Test fun nowhereToStandIsSaidSo() = planning {
        // Two wardrobes over the whole of the room, but for a gap too narrow to stand in.
        app.plans.openFile("full.json", """{"format":"decorait-layout","version":1,"state":{"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":600,"y":0},{"id":"c","x":600,"y":600},{"id":"d","x":0,"y":600}],
            "walls":[{"id":"1","startId":"a","endId":"b","openings":[]},{"id":"2","startId":"b","endId":"c","openings":[]},{"id":"3","startId":"c","endId":"d","openings":[]},{"id":"4","startId":"d","endId":"a","openings":[]}],
            "furniture":[{"id":"q","typeId":"wardrobe","name":"Wardrobe","x":-20,"y":-20,"width":640,"height":302,"rotation":0},{"id":"r","typeId":"wardrobe","name":"Wardrobe","x":-20,"y":318,"width":640,"height":302,"rotation":0}]}}""".encodeToByteArray()); wait()
        app.plans.heard()
        app.plans.pinch(5.0, 250.0, 250.0, 0.0, 0.0)
        val at = 300 * plan.zoom + plan.panX to 300 * plan.zoom + plan.panY
        app.plans.press(at.first, at.second); app.plans.lift(at.first, at.second); wait()
        assertNotNull(plan.room); app.plans.standHere()
        assertEquals("There's no space to stand in that room." to null, plan.said to mark(plan)); assertFalse(plan.marked)
    }

    @Test fun theMarkedViewIsOneTapAway() = planning {
        fun seen() = plan.scene!!.camera.toList()
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260); wait(); app.plans.use(PlanTool.SELECT); app.plans.letGo()
        assertFalse(plan.marked)
        // There's only a view to go to once they've been in, and only on the plan.
        app.plans.open3d(); app.plans.walk(still = true); assertFalse(plan.marked); app.plans.zoomIn(); val there = seen()
        app.plans.leaveWalk(); assertFalse(plan.marked); app.plans.close3d(); assertTrue(plan.marked)
        app.plans.walk(still = true); assertTrue(plan.walking && !plan.marked); assertEquals(there, seen())
        // Back goes to where they came in from.
        app.plans.backOut(); assertTrue(plan.scene == null && plan.marked)
        app.plans.open3d(); app.plans.walk(still = true); app.plans.backOut(); assertTrue(plan.scene != null && !plan.walking); app.plans.close3d()
        // It goes there with something picked, or a wall begun, and not to another floor.
        app.plans.selectAll(); assertTrue(plan.marked); app.plans.walk(still = true); assertEquals(there, seen()); app.plans.backOut()
        app.plans.use(PlanTool.WALL); app.plans.press(120.0, 120.0); app.plans.lift(120.0, 120.0); assertTrue(plan.drawing)
        app.plans.walk(still = true); assertEquals(there, seen()); assertFalse(plan.drawing); app.plans.backOut()
        app.plans.addFloor(true); assertFalse(plan.marked)
        app.plans.showFloor(plan.floors.last().id); assertTrue(plan.marked)
        app.plans.walk(still = true); assertEquals("1st floor" to there, plan.shownLabel to seen())
    }

    @Test fun theMarkIsMovedAndTurnedByAFinger() = planning {
        fun mark() = mark(plan)!!
        fun knobs() = plan.over.count { it is PlanPath && it.fill == 0xFFFFFFFF && it.stroke == 0xFF4F46E5 }
        fun near(a: Triple<Double, Double, Double>, x: Double, y: Double, way: Double) { assertEquals(x, a.first, 1e-6); assertEquals(y, a.second, 1e-6); assertEquals(0.0, sin((way - a.third) / 2), 1e-6) }
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260); wait(); app.plans.use(PlanTool.SELECT); app.plans.letGo()
        val hint = plan.hint; val corners = knobs(); val before = plan.canUndo to plan.unsaved
        app.plans.walk(still = true); app.plans.walkTo(null); app.plans.close3d()
        assertTrue(plan.hint.startsWith("Drag the dot"), plan.hint); assertEquals(corners + 1, knobs())
        fun pull(x: Double, y: Double, dx: Double, dy: Double) { app.plans.press(x, y); app.plans.moveTo(x + dx / 2, y + dy / 2); app.plans.lift(x + dx, y + dy) }
        // To the middle, wherever on the dot the finger is.
        var (x, y, way) = mark()
        pull(x + 5, y - 5, 200 - x, 180 - y)
        near(mark(), 200.0, 180.0, way); assertEquals(hint, plan.hint)
        assertEquals(before, plan.canUndo to plan.unsaved); assertNull(plan.picked)
        // By the cone it turns on the spot, as far as the finger goes round.
        fun turn(by: Double) { val (a, b, w) = mark(); app.plans.press(a + 40 * cos(w), b + 40 * sin(w)); app.plans.moveTo(a + 60 * cos(w + by / 2), b + 60 * sin(w + by / 2)); app.plans.lift(a + 70 * cos(w + by), b + 70 * sin(w + by)) }
        turn(1.0); near(mark(), 200.0, 180.0, way + 1); way += 1
        repeat(4) { turn(-2.0) }; way -= 8; near(mark(), 200.0, 180.0, way)
        // That's where walking goes on, looking that way.
        app.plans.walk(still = true); app.plans.zoomIn(); app.plans.close3d()
        mark().let { (a, b, w) -> assertEquals(0.0, sin((way - w) / 2), 1e-6); assertEquals(0.0, sin((atan2(b - 180, a - 200) - way) / 2), 1e-6) }
        // A wall is never stood in, and off the plan it stays where it last could be.
        mark().let { (a, b, _) -> pull(a, b, 200 - a, 180 - b) }
        app.plans.press(200.0, 180.0); app.plans.moveTo(200.0, 258.0)
        val wall = mark(); assertTrue(wall.second in 230.0..257.0, "$wall")
        app.plans.moveTo(200.0, 480.0); assertEquals(wall, mark())
        // A second finger puts it back, and then it's the view that moves.
        app.plans.takeBack(); near(mark(), 200.0, 180.0, way)
        app.plans.pinch(1.0, 200.0, 180.0, 10.0, 0.0); near(mark(), 210.0, 180.0, way); app.plans.pinch(1.0, 200.0, 180.0, -10.0, 0.0)
        // A tap is for what's under it. The rest of the plan is as it was, and so is dragging what's picked.
        app.plans.press(200.0, 180.0); app.plans.lift(202.0, 181.0); wait(); assertEquals("Unnamed room", plan.room); near(mark(), 200.0, 180.0, way)
        app.plans.selectAll(); assertNotNull(plan.picked)
        val walls = plan.base
        pull(200.0, 180.0, 40.0, 0.0); assertNotEquals(walls, plan.base)
        app.plans.undo(); app.plans.letGo()
        // Not while drawing.
        app.plans.use(PlanTool.WALL); assertEquals(corners, knobs()); val still = mark()
        app.plans.press(200.0, 180.0); app.plans.moveTo(240.0, 200.0); assertTrue(plan.drawing); assertEquals(still, mark()); app.plans.takeBack()
    }

    @Test fun takingTheStairs() = planning {
        fun state(stairs: String, more: String = "") = """{"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":1000,"y":0},{"id":"c","x":1000,"y":1000},{"id":"d","x":0,"y":1000}],
            "walls":[{"id":"1","startId":"a","endId":"b","openings":[]},{"id":"2","startId":"b","endId":"c","openings":[]},{"id":"3","startId":"c","endId":"d","openings":[]},{"id":"4","startId":"d","endId":"a","openings":[]}],"furniture":[$stairs]$more}"""
        fun stairs(id: String, direction: String, rotation: Int, x: Int = 425) = """{"id":"$id","typeId":"stairs","name":"Stairs","x":$x,"y":300,"width":150,"height":400,"rotation":$rotation,"direction":"$direction"}"""
        val up = state(stairs("t", "down", 180))
        app.plans.openFile("house.json", """{"format":"decorait-layout","version":1,"state":${state(stairs("s", "up", 0), ""","floors":[{"id":"f0","name":"1st floor"},{"id":"f1","name":"2nd floor","plan":$up}]""")}}""".encodeToByteArray()); wait()
        assertEquals(2, plan.floors.size)
        fun tap(x: Double, y: Double) { app.plans.press(x, y); app.plans.lift(x, y) }
        /** Turn around and tap here and there until they're somewhere else. */
        var spot = Triple(0, 0.0, 0.0)
        fun find(until: () -> Boolean) {
            app.plans.walkTo(null)
            repeat(12) {
                for (y in listOf(0.55, 0.7, 0.85)) for (x in listOf(0.2, 0.5, 0.8)) {
                    if (until()) return
                    app.plans.walkTo(null)
                    repeat(it) { drag(100, 100, 220, 100) }
                    spot = Triple(it, plan.scene!!.width * x, plan.scene!!.height * y)
                    tap(plan.scene!!.width * x, plan.scene!!.height * y)
                }
            }
            assertTrue(until())
        }
        app.plans.open3d(); app.plans.walk(still = true)
        assertTrue("the stairs" in plan.hint)
        find { plan.shownLabel == "2nd floor" }
        val (turns, x, y) = spot
        assertTrue(plan.walking); assertTrue(plan.described.startsWith("Walking through 2nd floor"))
        // Looking is no change to the plan, and it isn't where the room menu would have put them.
        assertFalse(plan.canUndo)
        val arrived = plan.scene!!.camera.toList(); app.plans.walkTo(null); assertNotEquals(arrived, plan.scene!!.camera.toList())
        find { plan.shownLabel == "1st floor" }
        assertTrue(plan.walking)
        // Walking to them takes a moment, and stepping back on the way calls it off.
        app.plans.leaveWalk(); app.plans.walk(still = false)
        fun again() { app.plans.walkTo(null); repeat(turns) { drag(100, 100, 220, 100) }; tap(x, y); assertEquals("1st floor", plan.shownLabel) }
        again(); app.plans.zoomOut(); wait(); assertEquals("1st floor", plan.shownLabel)
        again(); wait(); assertEquals("2nd floor" to arrived, plan.shownLabel to plan.scene!!.camera.toList())
        // Without the floor they go to, they say so.
        app.plans.showFloor(plan.floors.first().id)
        app.plans.close3d(); app.plans.deleteFloor(); app.plans.answer(""); wait()
        assertEquals(1, plan.floors.size)
        app.plans.open3d(); app.plans.walk(still = true)
        find { plan.said?.startsWith("There's no floor") == true }
        assertTrue(plan.walking)
    }

    @Test fun drawingAPlan() = planning {
        assertEquals(listOf(true, true, PlanTool.WALL), listOf(plan.editing, plan.empty, plan.tool))
        app.plans.use(PlanTool.ROOM)
        drag(100, 100, 300, 260)
        assertEquals("Floor plan with 4 walls, 1 room and 0 pieces of furniture", plan.described)
        assertTrue(plan.over.any { it is PlanText && it.text == "320 sq ft" }, plan.over.filterIsInstance<PlanText>().joinToString { it.text })
        assertNull(plan.doorToPlace)
        app.plans.use(PlanTool.DOOR); assertEquals(DoorKind.SWING, plan.doorToPlace)
        app.plans.placeDoors(DoorKind.BIFOLD); assertEquals(DoorKind.BIFOLD to true, plan.doorToPlace to ("a bifold door" in plan.hint)); app.plans.placeDoors(DoorKind.SWING)
        touch(185, 100)
        assertFalse(plan.drawing)
        touch(186, 100); assertEquals("No room for a door here.", plan.said)
        app.plans.use(PlanTool.SELECT)
        touch(185, 100)
        assertEquals("Door" to "3", plan.picked?.title to plan.picked?.width)
        app.plans.resize("4", null, null); assertEquals("4", plan.picked?.width); assertNotEquals("That’s as wide as fits here.", plan.said)
        app.plans.resize("90", null, null); assertEquals("20" to "That’s as wide as fits here.", plan.picked?.width to plan.said)
        app.plans.undo(); app.plans.undo(); touch(185, 100); assertEquals("3", plan.picked?.width)
        app.plans.add(PlanCatalog.furniture.first { it.id == "sofa" })
        assertEquals(listOf("Sofa", "7", "3", "0"), plan.picked!!.run { listOf(title, width, depth, rotation) })
        app.plans.resize("8,5", "3", "90")
        assertEquals(listOf("8.5", "3", "90"), plan.picked!!.run { listOf(width, depth, rotation) })
        app.plans.resize("wide", "-2", ""); assertEquals("8.5" to "3", plan.picked?.width to plan.picked?.depth)
        app.plans.deletePicked()
        assertNull(plan.picked)
        app.plans.undo(); app.plans.undo(); app.plans.undo()
        assertEquals("Floor plan with 4 walls, 1 room and 0 pieces of furniture", plan.described)
        app.plans.redo(); assertTrue(plan.canRedo && plan.canUndo)
        // A room is named by a second tap, and a second finger undoes nothing.
        app.plans.letGo()
        touch(130, 230); wait(); assertEquals("Unnamed room", plan.room)
        touch(130, 230); assertEquals("Room name", plan.ask?.hint)
        app.plans.answer(" Den "); assertTrue(plan.over.any { it is PlanText && it.text == "Den" })
        app.plans.press(100.0, 180.0); app.plans.moveTo(60.0, 180.0); app.plans.takeBack(); app.plans.pinch(1.5, 200.0, 200.0, 4.0, 0.0)
        assertTrue(plan.described.startsWith("Floor plan with 4 walls, 1 room"))
    }

    @Test fun withoutASubscriptionThereAreOnlyWalls() = planning(full = false) {
        drag(100, 100, 300, 100)
        assertTrue(plan.described.startsWith("Floor plan with 1 wall,"))
        assertTrue(plan.locked(PlanTool.DOOR) && !plan.locked(PlanTool.WALL) && !plan.locked(PlanTool.SELECT))
        app.plans.use(PlanTool.DOOR); assertEquals(PlanTool.WALL, plan.tool)
        assertTrue("subscription" in plan.said!!)
        app.plans.save(); app.plans.exportPng(); app.plans.add(PlanCatalog.furniture.first()); wait()
        assertEquals(listOf(null, null), listOf(plan.ask, plan.file))
        assertFalse(calls.any { it.method == HttpMethod.Post && it.url.encodedPath == "/api/layouts" })
        app.plans.undo(); assertTrue(plan.empty)
    }

    @Test fun doorsAndWindowsSayTheirKindAndHeights() = planning {
        fun shown(what: String): List<Any?> {
            app.plans.openFile("plan.json", """{"format":"decorait-layout","version":1,"state":{"ceiling":400,"unit":"ft","corners":[{"id":"a","x":0,"y":0},{"id":"b","x":1000,"y":0}],"walls":[{"id":"w","startId":"a","endId":"b","openings":[{"id":"d","position":0.5,"width":300,$what}]}]}}""".encodeToByteArray())
            plan.ask?.let { app.plans.answer() }
            wait(); app.plans.selectAll(); app.plans.letGo()
            touch((500 * plan.zoom + plan.panX).toInt(), plan.panY.toInt())
            return plan.picked!!.run { listOf(title, tall, sill, reverse, inverts) }
        }
        assertEquals(listOf("Door", "6' 8\"", null, "Reverse swing", true), shown(""""type":"door""""))
        assertEquals(listOf("Double door", "7'", null, null, true), shown(""""type":"door","double":true,"height":350"""))
        assertEquals(listOf("Pocket door", "6' 8\"", null, "Slide the other way", false), shown(""""type":"door","kind":"pocket""""))
        // Under the 8-foot ceiling, whatever's set.
        assertEquals(listOf("Opening", "8'", null, null, false), shown(""""type":"door","kind":"open","height":900"""))
        assertEquals(listOf("Window", "5'", "2'", null, false), shown(""""type":"window","height":250,"sill":100"""))

        // Typed: a window has to fit under the ceiling, and clearing one puts back the usual.
        app.plans.raise("7'", "2'"); assertEquals("6'" to "The ceiling is 8' high and this starts 2' off the floor, so it was set to 6'.", plan.picked?.tall to plan.said)
        app.plans.raise("", null); assertEquals("4'" to "2'", plan.picked?.run { tall to sill })
        app.plans.raise(null, "0"); assertEquals("0'", plan.picked?.sill)
        app.plans.raise("tall", null); assertEquals("4'" to "Type a height like 6' 8\" or 80\".", plan.picked?.tall to plan.said)
        app.plans.undo(); assertEquals("2'", plan.picked?.sill)
        app.plans.turnInto(DoorKind.POCKET); assertEquals("Window", plan.picked?.title)

        shown(""""type":"door""""); app.plans.raise("84", null); assertEquals("7'", plan.picked?.tall)
        app.plans.raise("7'", null); app.plans.raise("7' ", null)
        app.plans.turnInto(DoorKind.POCKET); assertEquals(listOf("Pocket door", DoorKind.POCKET, "7'", "6"), plan.picked?.run { listOf(title, door, tall, width) })
        // Too wide for one that swings: a usual width.
        app.plans.turnInto(DoorKind.SWING); assertEquals("Door" to "3", plan.picked?.run { title to width })
        app.plans.undo(); app.plans.undo(); assertEquals("Door" to "6", plan.picked?.run { title to width })
        app.plans.undo(); assertEquals("6' 8\"" to false, plan.picked?.tall to plan.canUndo)
    }

    @Test fun whatsTypedGoesToThePartItWasTypedFor() = planning {
        app.plans.openFile("plan.json", """{"format":"decorait-layout","version":1,"state":{"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":1000,"y":0}],"walls":[{"id":"w","startId":"a","endId":"b","openings":[{"id":"d1","type":"door","position":0.25,"width":150},{"id":"d2","type":"door","position":0.75,"width":150}]}]}}""".encodeToByteArray())
        wait()
        fun tap(x: Int) = touch((x * plan.zoom + plan.panX).toInt(), plan.panY.toInt())
        fun type(width: String, tall: String) = plan.picked!!.let { app.plans.typing(it.id, width, it.depth, it.rotation, tall, it.sill) }
        tap(250); val first = plan.picked!!.id
        type("3.5", "7'")
        // Another door is tapped without finishing.
        tap(750); assertNotEquals(first, plan.picked?.id); assertEquals("3" to "6' 8\"", plan.picked?.run { width to tall })
        tap(250); assertEquals("3.5" to "7'", plan.picked?.run { width to tall })

        // Done, and a wrong height leaves things as they were.
        type("3.5", "tall"); assertEquals("7'", app.plans.finishTyping()?.tall); assertNotNull(plan.said)
        // Undoing right after typing takes back only that.
        type("3.5", "5'"); app.plans.undo(); assertEquals("7'", plan.picked?.tall)
        // Typed, then another kind picked: both.
        type("3.5", "6'"); app.plans.turnInto(DoorKind.POCKET); assertEquals(listOf("Pocket door", "6'"), plan.picked?.run { listOf(title, tall) })
        // Only typed text counts, not what the boxes had before the plan changed.
        type("3.5", "6'"); app.plans.letGo(); tap(750); assertEquals("3" to "6' 8\"", plan.picked?.run { width to tall })
    }

    @Test fun eachFloorHasItsOwnCeiling() = planning {
        app.plans.openFile("plan.json", """{"format":"decorait-layout","version":1,"state":{"corners":[{"id":"a","x":0,"y":0},{"id":"b","x":1000,"y":0}],"walls":[{"id":"w","startId":"a","endId":"b","openings":[{"id":"d","type":"door","position":0.5,"width":150,"height":450}]}]}}""".encodeToByteArray())
        wait()
        assertEquals(listOf("", "8' 6\"", "Ceiling height"), plan.run { listOf(ceiling, usualCeiling, ceilingLabel) })
        app.plans.typingCeiling("10"); assertEquals("", plan.ceiling); app.plans.finishTyping(); assertEquals("10'", plan.ceiling)

        // The next one starts as high, then has its own; one being typed goes to the floor it was typed for.
        app.plans.addFloor(true); assertEquals("10'" to "Ceiling height, 2nd floor", plan.ceiling to plan.ceilingLabel)
        app.plans.typingCeiling("7"); app.plans.showFloor(plan.floors.last().id); assertEquals("10'", plan.ceiling)
        app.plans.showFloor(plan.floors.first().id); assertEquals("7'", plan.ceiling)
        app.plans.undo(); assertEquals("10'", plan.ceiling); app.plans.redo(); assertEquals("7'", plan.ceiling)

        // A lower one says what no longer fits under it; what was set comes back with a higher one.
        app.plans.showFloor(plan.floors.last().id)
        app.plans.typingCeiling("8"); app.plans.finishTyping(); assertEquals("1 door or window is too high for this ceiling, so it stops at it.", plan.said)
        touch((500 * plan.zoom + plan.panX).toInt(), plan.panY.toInt()); assertEquals("8'", plan.picked?.tall)
        app.plans.typingCeiling(""); app.plans.measure(PlanUnit.METRES); assertEquals("" to "2.59m", plan.ceiling to plan.usualCeiling)
        app.plans.typingCeiling("270"); app.plans.finishTyping(); assertEquals("2.70m", plan.ceiling)
        // Clearing the floor leaves it.
        app.plans.clearAll(); app.plans.answer(); assertEquals("2.70m", plan.ceiling)
    }

    @Test fun aPlanOfSeveralFloors() = planning {
        fun names() = plan.floors.map { it.name }
        assertEquals("Floors" to false, plan.floorLabel to plan.severalFloors)
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260)
        app.plans.addFloor(true)
        assertEquals(listOf("2nd floor", "1st floor") to "2nd floor", names() to plan.floorLabel)
        assertEquals("2nd floor: floor plan with 4 walls, 1 room and 0 pieces of furniture", plan.described)
        assertEquals("Show the floor below faintly", plan.underLabel)
        app.plans.copyOutside(false); app.plans.addFloor(false)
        assertEquals(listOf(true, false, "Basement", "Show the floor above faintly"), listOf(plan.empty, plan.blank, plan.floorLabel, plan.underLabel))
        // Drawn faintly under it, or not.
        val with = plan.base.size; app.plans.showUnder(false); assertTrue(plan.base.size < with); app.plans.showUnder(true)
        app.plans.renameFloor(); assertEquals("Basement", plan.ask?.field); app.plans.answer(" Cellar "); assertEquals("Cellar", plan.floorLabel)

        // An empty floor can't be a picture, but the plan can be saved, with all of them.
        app.plans.exportPng(); wait(); assertNull(plan.file); assertTrue(plan.said!!.startsWith("There’s nothing"))
        answers["GET /api/layouts/by-name"] = { Reply(404, "{}") }
        answers["POST /api/layouts"] = { Reply(201, """{"id":"p1","name":"House"}""") }
        app.plans.save(); app.plans.answer("House"); wait()
        val state = calls.last { it.method == HttpMethod.Post && it.url.encodedPath == "/api/layouts" }.json().getValue("state").jsonObject
        assertEquals(4, state.getValue("walls").jsonArray.size)
        assertEquals(listOf("Cellar", "1st floor", "2nd floor"), state.getValue("floors").jsonArray.map { it.jsonObject.str("name") })
        assertFalse(plan.unsaved)

        // Looking isn't a change; a picture says which floor it is.
        app.plans.showFloor(plan.floors.first().id); assertFalse(plan.unsaved)
        app.plans.exportPng(); wait(); assertEquals("floor-plan-2nd-floor.png", plan.file!!.toPath().name); app.plans.shared()

        // Clearing asks about the one floor, and it's still the same plan.
        app.plans.clearAll(); assertTrue(plan.ask!!.text!!.startsWith("Clear 2nd floor? The other floors stay")); app.plans.answer()
        assertEquals(true to 3, plan.empty to plan.floors.size); assertEquals("House", plan.title)
        app.plans.deleteFloor(); app.plans.answer(); assertEquals("2nd floor deleted." to "1st floor", plan.said to plan.floorLabel)
        app.plans.undo(); assertEquals("2nd floor", plan.floorLabel)

        // Closed and opened again, they're all there.
        app.plans.close(); wait()
        val again = Decorait(engine, fs, "https://web.test", "/data".toPath(), store, images, FakeText, "/cache".toPath(), test.backgroundScope, true, StandardTestDispatcher(test.testScheduler)) { clock }
        wait(); assertEquals(names(), again.plans.state.value.floors.map { it.name })
    }

    @Test fun plansAreSavedAndOpened() = planning {
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260)
        app.plans.save(); assertEquals("Untitled layout", plan.ask?.field)
        answers["POST /api/layouts"] = { Reply(500, """{"error":"no"}""") }
        app.plans.answer(" Flat "); wait()
        assertEquals("Try again" to true, plan.ask?.yes to plan.unsaved)
        answers["POST /api/layouts"] = { Reply(201, """{"id":"p1","name":"Flat","updated_at":"2026-12-04T10:00:00Z"}""") }
        app.plans.answer(); wait()
        assertEquals(listOf("Layout saved.", "Flat", false), listOf(plan.said, plan.title, plan.unsaved))
        val sent = last("/api/layouts").let { r -> calls.last { it.method == HttpMethod.Post && it.url.encodedPath == "/api/layouts" } }.json()
        assertEquals("Flat", sent.str("name"))
        assertTrue(sent.str("preview_data_url").startsWith("data:image/jpeg;base64,"))
        val state = sent.getValue("state").jsonObject
        assertEquals(4 to 4, state.getValue("walls").jsonArray.size to state.getValue("corners").jsonArray.size)

        // Another plan of that name is only replaced when they say so; their own is just saved.
        answers["GET /api/layouts/by-name"] = { Reply(200, """{"id":"p2","name":"Flat"}""") }
        answers["PUT /api/layouts/p2"] = { Reply(200, """{"id":"p2","name":"Flat"}""") }
        answers["PUT /api/layouts/p1"] = { Reply(200, """{"id":"p1","name":"Flat"}""") }
        app.plans.save(); app.plans.answer("Flat"); wait(); assertNull(plan.ask); assertEquals(1, count("/api/layouts/p1"))
        app.plans.save(); app.plans.answer("Loft"); wait()
        assertEquals("Overwrite", plan.ask?.yes); assertEquals(0, count("/api/layouts/p2"))
        app.plans.answer(); wait(); assertEquals(1, count("/api/layouts/p2"))
        // A new name that's free renames it, rather than making a copy.
        answers["GET /api/layouts/by-name"] = { Reply(404, "{}") }
        app.plans.save(); app.plans.answer("Flat"); wait(); assertEquals(2 to "Flat", count("/api/layouts/p2") to plan.title)
        // Deleted on another device: it's saved as a new one.
        answers["PUT /api/layouts/p2"] = { Reply(404, """{"error":"Not found"}""") }
        app.plans.save(); app.plans.answer("Flat"); wait(); assertEquals("Layout saved." to null, plan.said to plan.ask)
        app.plans.save(); app.plans.answer("Flat"); wait(); assertEquals(2, count("/api/layouts/p1"))

        // Closed and opened again with no signal, it's all there.
        app.plans.use(PlanTool.ROOM); drag(320, 100, 420, 260); app.plans.close(); wait()
        assertEquals("Flat" to false, plan.working to plan.editing)
        val again = Decorait(engine, fs, "https://web.test", "/data".toPath(), store, images, FakeText, "/cache".toPath(), test.backgroundScope, true, StandardTestDispatcher(test.testScheduler)) { clock }
        wait()
        assertEquals(listOf("Flat", true, plan.described), again.plans.state.value.run { listOf(working, unsaved, described) })

        // Opening another asks first.
        answers["GET /api/layouts"] = { Reply(200, """{"layouts":[{"id":"p3","name":"","updated_at":"2026-12-04T10:00:00Z","preview_data_url":"data:image/jpeg;base64,AAAA"},{"id":"p4","name":"Attic"}]}""") }
        answers["GET /api/layouts/p3"] = { Reply(200, """{"id":"p3","name":"Loft","state":${state}}""") }
        app.plans.refresh(); wait()
        assertEquals(listOf("Untitled layout", "Attic"), plan.saved!!.map { it.name }); assertNotNull(plan.saved!![0].preview); assertNull(plan.saved!![1].preview)
        app.plans.open("p3"); assertEquals("Leave", plan.ask?.yes); app.plans.dismiss(); assertEquals("Flat", plan.title)
        app.plans.open("p3"); app.plans.answer(); wait()
        assertEquals(listOf("Loft", true, false), listOf(plan.title, plan.editing, plan.unsaved)); assertTrue("4 walls" in plan.described)
        app.plans.open("p4"); wait(); assertTrue(plan.said!!.startsWith("Couldn’t open")); assertEquals("Loft", plan.title)
        answers["DELETE /api/layouts/p4"] = { Reply(204, "") }
        app.plans.delete("p4"); assertEquals(0, count("/api/layouts/p4") - 1); app.plans.answer(); wait()
        assertEquals(listOf("p3"), plan.saved!!.map { it.id })
        app.account.signOut(); wait()
        assertTrue(plan.empty && plan.working == null && plan.saved == null && !fs.exists("/data/plan.json".toPath()))
    }

    @Test fun aPlanKeepsItsUnitAndWalls() = planning {
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260)
        assertEquals("4.5″" to 9, plan.wallLabel to plan.wall)
        app.plans.wallThickness(12); app.plans.wallThickness(16); assertEquals("8″", plan.wallLabel)
        app.plans.undo(); assertEquals("4.5″", plan.wallLabel, "one slide is one step"); app.plans.redo()
        app.plans.measure(PlanUnit.METRES)
        assertTrue(plan.over.any { it is PlanText && it.text == "29.7 sq m" }, plan.over.filterIsInstance<PlanText>().joinToString { it.text })
        app.plans.undo(); assertEquals(PlanUnit.METRES, plan.unit); app.plans.redo()
        app.plans.add(PlanCatalog.furniture.first { it.id == "sofa" }); assertEquals("2.13", plan.picked?.width)
        app.plans.resize("3", null, null); assertEquals("3", plan.picked?.width)
        answers["POST /api/layouts"] = { Reply(201, """{"id":"p1","name":"Flat"}""") }
        app.plans.save(); app.plans.answer("Flat"); wait()
        val state = calls.last { it.method == HttpMethod.Post && it.url.encodedPath == "/api/layouts" }.json().getValue("state").jsonObject
        assertEquals("m", state.str("unit")); assertEquals(400 / 12.0, state.getValue("wallThickness").jsonPrimitive.double, 1e-9)
        // A plan from before they were kept has usual walls, in the unit in use.
        answers["GET /api/layouts/p3"] = { Reply(200, """{"id":"p3","name":"Old","state":${JsonObject(state - "unit" - "wallThickness")}}""") }
        app.plans.open("p3"); wait(); assertEquals("11 cm" to PlanUnit.METRES, plan.wallLabel to plan.unit)
        answers["GET /api/layouts/p4"] = { Reply(200, """{"id":"p4","name":"New","state":${JsonObject(state + ("unit" to JsonPrimitive("ft")))}}""") }
        app.plans.open("p4"); wait(); assertEquals("8″" to PlanUnit.FEET, plan.wallLabel to plan.unit)
    }

    @Test fun clearingCanBeUndone() = planning {
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260)
        answers["POST /api/layouts"] = { Reply(201, """{"id":"p1","name":"Flat"}""") }
        answers["PUT /api/layouts/p1"] = { Reply(200, """{"id":"p1","name":"Flat"}""") }
        app.plans.save(); app.plans.answer("Flat"); wait()
        app.plans.clearAll(); app.plans.answer(); assertTrue(plan.empty && plan.canUndo)
        app.plans.undo(); assertTrue("4 walls, 1 room" in plan.described)
        app.plans.save(); app.plans.answer("Flat"); wait(); assertEquals(1, count("/api/layouts/p1"), "it's that plan again")
    }

    @Test fun roomsSideBySideShareAWall() = planning {
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260); drag(300, 100, 400, 200)
        assertTrue("8 walls, 2 rooms" in plan.described, plan.described)
        app.plans.use(PlanTool.SELECT); touch(130, 230); touch(130, 230); app.plans.answer("Den")
        // The wall between them is dragged, and the name goes along.
        app.plans.letGo(); app.plans.press(300.0, 150.0); app.plans.moveTo(270.0, 150.0); app.plans.moveTo(260.0, 150.0); app.plans.lift(260.0, 150.0)
        assertTrue("2 rooms" in plan.described && plan.over.any { it is PlanText && it.text == "Den" }, plan.described)
        app.plans.use(PlanTool.WALL); app.plans.stopDrawing(); touch(150, 100); touch(150, 260)
        assertTrue("3 rooms" in plan.described, plan.described)
    }

    @Test fun plansGoOutAndComeBackAsFiles() = planning {
        app.plans.exportPng(); assertTrue("nothing to export" in plan.said!!)
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260)
        app.plans.exportPng(); wait()
        assertTrue(plan.file!!.endsWith("/floor-plan.png"))
        assertTrue(images.plans.last().let { (d, quality) -> quality == null && d.shapes.any { it is PlanText && it.text == "20'" } })
        app.plans.shared(); app.plans.withDimensions(false); app.plans.exportSvg(); wait()
        val svg = fs.read(plan.file!!.toPath()) { readUtf8() }
        assertTrue(svg.startsWith("<svg") && "320 sq ft" in svg && "20'" !in svg, svg.take(300))
        app.plans.shared(); app.plans.exportFile(); wait()
        val file = fs.read(plan.file!!.toPath()) { readByteArray() }
        assertTrue(plan.file!!.endsWith(".decorait-layout.json"))
        app.plans.openFile("a.json", "{}".encodeToByteArray()); app.plans.answer(); wait()
        assertTrue("isn’t a DecorAIt layout" in plan.said!!); assertTrue("4 walls" in plan.described)
        app.plans.clearAll(); app.plans.answer(); assertTrue(plan.empty)
        app.plans.openFile("a.decorait-layout.json", file); wait()
        assertTrue("4 walls" in plan.described && plan.unsaved && plan.editing)
    }

    @Test fun anExportCutsNothingOff() = planning {
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260)
        app.plans.use(PlanTool.DOOR); touch(185, 100)
        app.plans.exportPng(); wait()
        val d = images.plans.last().first
        for (t in d.shapes.filterIsInstance<PlanText>()) assertTrue(t.x - t.size > d.x && t.x + t.size < d.x + d.width && t.y - t.size / 2 > d.y && t.y + t.size / 2 < d.y + d.height, t.text)
        for (p in d.shapes.filterIsInstance<PlanPath>().filter { s -> s.steps.size == 6 }) assertTrue(p.steps[4] in d.x..d.x + d.width && p.steps[5] in d.y..d.y + d.height)
    }

    @Test fun thePlanHoldsStillUnderAFinger() = planning {
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260)
        app.plans.use(PlanTool.SELECT)
        val was = plan.panX to plan.panY
        app.plans.press(200.0, 100.0)
        app.plans.size(500.0, 300.0) // the panel below grew
        assertEquals(was, plan.panX to plan.panY)
        app.plans.lift(200.0, 100.0)
        assertTrue(was != plan.panX to plan.panY)
    }

    @Test fun aPictureToTrace() = planning {
        images.empty = false
        app.plans.addPicture("nonsense".encodeToByteArray()); wait(); assertTrue("didn’t open" in plan.said!!)
        app.plans.addPicture("400x300 a".encodeToByteArray()); wait()
        val shown = plan.base.filterIsInstance<PlanPicture>().single()
        assertEquals("400x300 a", fs.read(shown.path!!.toPath()) { readUtf8() })
        assertEquals(0.5 to "Snap to image", plan.picked?.opacity to plan.picked?.snapLabel)
        app.plans.fade(0.8); assertEquals(0.8, plan.base.filterIsInstance<PlanPicture>().single().opacity)
        app.plans.snapToPicture(); wait(); assertTrue("analyze" in plan.said!!, "a picture with no lines")
        app.plans.deletePicked(); assertTrue(plan.empty)
    }

    private val World.check get() = app.plans.importer.state.value
    private val drawings by lazy { Json.parseToJsonElement(WEB_VECTORS).jsonObject.getValue("planFiles").jsonArray.map { it.jsonObject }.associate { it.str("name") to Base64.decode(it.str("data")) } }
    private fun World.bringIn(name: String) { app.plans.openFile(name, drawings.getValue(name)); app.plans.importer.size(400.0, 500.0); wait() }
    /** Touches a place in the drawing, from 0 to 1 across what's on the screen. */
    private fun World.point(x: Double, y: Double) = app.plans.importer.run { press(x, y); lift(x, y) }

    @Test fun aDrawingBecomesAPlan() = planning {
        images.empty = false
        answers["POST /api/classify-plan"] = { Reply(503, """{"error":"The AI service is busy."}""") }
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260)
        app.plans.openFile("old.dwg", ByteArray(20)); assertTrue(plan.ask!!.tells && "DWG" in plan.ask!!.text!!); app.plans.answer()
        app.plans.openFile("bad.pdf", "%PDF-1.4 nothing".encodeToByteArray()); app.plans.answer(); wait(); assertEquals("Import failed", plan.ask!!.title); app.plans.answer()
        app.plans.openFile("bad.dxf", ByteArray(3000) { it.toByte() }); app.plans.answer(); wait(); assertEquals("Import failed", plan.ask!!.title); app.plans.answer()

        bringIn("01-simple-apartment.dxf"); assertFalse(check.open)
        assertTrue("Replace the current" in plan.ask!!.text!!); app.plans.answer(); wait()
        assertTrue(check.open && check.check == ImportCheck.UNAVAILABLE && "unavailable (The AI service is busy)" in check.status, check.status)
        assertEquals("30.5 × 20.5 ft", check.size)
        assertEquals(listOf("Walls 10", "Doors 3", "Windows 2"), check.found.take(3).map { it.label })
        assertTrue(check.found.last().let { it.kind == PartKind.ANNOTATION || it.shown })
        val body = last("/api/classify-plan").json()
        assertEquals("dxf", body.str("source")); assertTrue(body.str("overview").startsWith("data:image/png;base64,") && body.getValue("groups").jsonArray.isNotEmpty() && body.getValue("texts").jsonArray.isNotEmpty())

        // Words of a room's name are nearest the top; every one of them is purple.
        val name = check.shapes.filterIsInstance<PlanText>().first { it.text == "LIVING ROOM" }
        fun at(x: Double, y: Double) = point(x * check.zoom + check.panX, y * check.zoom + check.panY)
        at(name.x, name.y); assertEquals("LIVING ROOM", check.room!!.name)
        app.plans.importer.nameRoom(" "); assertNotNull(check.room!!.problem)
        app.plans.importer.nameRoom("Lounge"); assertNull(check.room)
        val bed = check.shapes.filterIsInstance<PlanText>().first { it.text == "BEDROOM" }
        at(bed.x, bed.y); app.plans.importer.notARoom(); at(bed.x, bed.y); assertNull(check.room!!.name)
        app.plans.importer.useAsRoom(); assertEquals("BEDROOM", check.room!!.name); app.plans.importer.letGo()
        app.plans.importer.resize("61", check.depth); wait(); assertEquals("61 × 41 ft" to "Scaled to the size you entered.", check.size to check.sizeNote)
        app.plans.importer.resize("30.5", null); wait()

        app.plans.importer.finish(); wait()
        assertFalse(check.open)
        assertTrue("Imported 10 walls, 3 doors, 2 windows, 3 named rooms" in plan.said!! && "30' × 20'" in plan.said!!, plan.said)
        assertTrue("10 walls" in plan.described && plan.unsaved)
        assertTrue(plan.base.none { it is PlanPicture } && plan.base.first() is PlanPath, "its lines are drawn")
        // They're in what's sent out, and after going to the server and back.
        app.plans.exportSvg(); wait(); assertTrue("#4b5058" in fs.read(plan.file!!.toPath()) { readUtf8() }); app.plans.shared()
        app.plans.undo(); assertTrue("4 walls" in plan.described); app.plans.redo(); assertTrue("10 walls" in plan.described)
    }

    @Test fun whatTheAIThinksIsGoneThrough() = planning {
        images.empty = false
        val r = Reading.of("a", Pdf.read(drawings.getValue("01-simple-apartment.pdf")))
        // It takes the doors for furniture, and everything else for what it looks like.
        val doors = r.things.filter { it.kind == PartKind.DOOR }.ifEmpty { r.things.filter { !it.walls }.take(2) }
        assertTrue(doors.isNotEmpty(), "${r.things.size}")
        answers["POST /api/classify-plan"] = { Reply(200, """{"groups":[],"objects":[${doors.joinToString { """{"id":"${it.id}","category":"wall","furniture_type":"none"}""" }}],"room_labels":[{"id":"T0","name":"Den"}],"hidden_texts":["T1"]}""") }
        app.plans.close() // from the list
        bringIn("01-simple-apartment.pdf")
        assertTrue(check.open && check.check == ImportCheck.DONE && check.unsure, check.status + doors.map { it.first })
        run {
            app.plans.importer.walk(); assertTrue(check.part!!.title == "AI thinks this is a wall" && check.part!!.step!!.startsWith("1 of"))
            app.plans.importer.choose(PartKind.FURNITURE); assertTrue(check.part!!.becomes!!.startsWith("Stays as drawn lines"))
            app.plans.importer.choosePiece("queen-bed"); assertEquals("Queen Bed", check.part!!.piece!!.name)
            repeat(5) { app.plans.importer.next() }; assertNull(check.part)
        }
        assertTrue(check.shapes.filterIsInstance<PlanText>().any { it.text == "Den" })
        app.plans.importer.cancel(); assertFalse(check.open || plan.editing)
        bringIn("01-simple-apartment.dxf"); assertTrue(check.open)
        app.plans.importer.finish(); wait(); assertTrue(plan.editing && "1 named rooms" in plan.said!!, plan.said)
        app.account.signOut(); wait(); assertTrue(plan.empty && !check.open)
    }

    @Test fun fengShuiOfAPlan() = planning {
        app.plans.fengShui(); assertTrue("Draw walls" in plan.said!!)
        app.plans.use(PlanTool.ROOM); drag(100, 100, 300, 260)
        app.plans.fengShui(); assertTrue("Add furniture" in plan.said!!)
        app.plans.add(PlanCatalog.furniture.first { it.id == "dresser" }); app.plans.add(PlanCatalog.furniture.first { it.id == "bookshelf" })
        app.plans.fengShui(); wait()
        val feng = plan.feng!!
        assertTrue(feng.score < 8 && feng.tips.isNotEmpty() && feng.betterScore!! >= 8, "${feng.score} ${feng.betterScore}")
        app.plans.applyBetter(); assertEquals(null to "Layout applied.", plan.feng to plan.said)
        app.plans.fengShui(); wait(); assertEquals(feng.betterScore, plan.feng!!.score)
        app.plans.closeFeng(); app.plans.undo(); app.plans.fengShui(); wait(); assertEquals(feng.score, plan.feng!!.score)
        assertEquals(1, calls.count { it.url.encodedPath == "/api/layouts" }, "all of it on the phone")
    }

    @Test fun renderingARoom() = planning {
        app.rooms.open(); assertFalse(render.open); assertTrue("enclosed room" in plan.said!!)
        app.plans.use(PlanTool.ROOM); drag(100, 100, 200, 180); drag(220, 100, 400, 260)
        app.rooms.open(); wait()
        assertEquals(listOf(true, 2, "18 × 16 ft, 288 sq ft", 4), render.run { listOf(open, rooms.size, facts, views.size) })
        assertTrue(render.canRender && fs.exists(render.guide!!.toPath()))
        val before = render.guide
        app.rooms.stand(render.views[1].id); wait(); assertTrue(render.guide != before)
        app.rooms.style("japandi".takeIf { id -> PlanCatalog.roomStyles.any { it.id == id } } ?: PlanCatalog.roomStyles[1].id)
        answers["HEAD /api/photos/*"] = { Reply(404, "") }
        answers["PUT /api/photos/*"] = { Reply(201, "{}") }
        answers["POST /api/jobs"] = { Reply(202, """{"job":{"id":"j1","kind":"room-render","status":"running"}}""") }
        answers["GET /api/jobs/j1"] = { Reply(200, """{"job":{"id":"j1","status":"succeeded","imageUrl":"https://web.test/made.jpg"}}""") }
        answers["GET /made.jpg"] = { Reply(200, "1152x768 made") }
        app.rooms.render(); app.rooms.render(); wait()
        assertEquals(1, count("/api/jobs"))
        val sent = last("/api/jobs").json()
        assertEquals(listOf("room-render", "true"), listOf(sent.str("kind"), sent.str("premium"))); assertTrue("288 sq ft" in sent.str("roomBrief") && sent.str("stylePrompt").isNotEmpty())
        assertEquals("1152x768 made", fs.read(render.shown!!.picture.toPath()) { readUtf8() }); assertEquals("Render again", render.button)
        app.rooms.showGuide(); assertEquals(render.guide, render.picture)
        // It failed: said, and it can be tried again.
        answers["GET /api/jobs/j1"] = { Reply(200, """{"job":{"id":"j1","status":"failed","error":{"message":"Too busy."}}}""") }
        app.rooms.render(); wait(); assertEquals("Render failed: Too busy." to true, render.error to render.canRender)
        app.rooms.pick(render.rooms[1].id); wait(); assertEquals(0 to "10 × 8 ft, 80 sq ft", render.renders.size to render.facts)
        app.rooms.tapMap(16.0, 13.0); app.rooms.pick(render.rooms[0].id); assertEquals(1, render.renders.size)
    }

    @Test fun renderingWhatSomeoneWalkingSees() = planning {
        app.plans.use(PlanTool.ROOM); drag(100, 100, 200, 180); drag(220, 100, 400, 260)
        app.rooms.open(); wait(); val usual = render.views; val biggest = render.roomId; app.rooms.close()
        app.plans.open3d(); app.plans.walk(still = true)
        val small = plan.walkRooms.first { it.key != biggest }.key
        app.plans.walkTo(small); drag(100, 100, 160, 120)
        val seen = plan.scene!!.camera.toList()
        app.rooms.open(); wait()
        assertEquals(Triple(small, "Your view", "own"), Triple(render.roomId, render.views.first().name, render.viewId))
        assertEquals("3D guide, your view" to true, render.caption to render.canRender)
        // It's one of the places to stand, in that room only.
        val own = render.guide
        app.rooms.stand(render.views[1].id); wait(); assertNotEquals(own, render.guide); app.rooms.stand("own"); wait(); assertEquals("own", render.viewId)
        app.rooms.pick(biggest); wait(); assertEquals(usual, render.views)
        app.rooms.pick(small); wait(); assertEquals("own", render.viewId)
        answers["HEAD /api/photos/*"] = { Reply(200, "") }
        answers["POST /api/jobs"] = { Reply(202, """{"job":{"id":"j1","kind":"room-render","status":"running"}}""") }
        answers["GET /api/jobs/j1"] = { Reply(200, """{"job":{"id":"j1","status":"succeeded","imageUrl":"https://web.test/made.jpg"}}""") }
        answers["GET /made.jpg"] = { Reply(200, "1152x768 made") }
        app.rooms.render(); wait()
        assertTrue("The photo is taken from inside the room at eye level" in last("/api/jobs").json().str("roomBrief")); assertTrue(render.caption.endsWith(", your view"), render.caption)
        // Back where they were. Next time it's what they see then, not the last render.
        app.rooms.close(); assertTrue(plan.walking); assertEquals(seen, plan.scene!!.camera.toList())
        app.rooms.open(); wait(); assertEquals(Triple("own", null, 1), Triple(render.viewId, render.shown, render.renders.size)); app.rooms.close()
        app.plans.leaveWalk(); app.rooms.open(); wait(); assertEquals(biggest to usual, render.roomId to render.views)
    }

    @Test fun aRoomsFloorAndWallsArePicked() = planning {
        app.plans.use(PlanTool.ROOM); drag(100, 100, 200, 180); drag(220, 100, 400, 260)
        app.plans.use(PlanTool.SELECT); assertNull(plan.finish); app.plans.pickFloor("oak"); assertNull(plan.finish)
        fun fills() = plan.base.filterIsInstance<PlanPath>().mapNotNull { it.fill }
        fun outlined() = plan.over.filterIsInstance<PlanPath>().any { it.fill == null && it.stroke == 0xFF4F46E5 && it.width == 2 / plan.zoom && it.steps.last() == 4.0 }
        val plain = fills()
        // The panel waits for a second tap, which names the room.
        touch(150, 120); assertTrue(outlined()); assertNull(plan.room)
        touch(150, 120); assertEquals("Name this room", plan.ask!!.title); app.plans.answer(); assertNotNull(plan.room)
        app.plans.letGo(); touch(150, 120); wait()
        assertEquals("Floor: not picked" to "Walls: not picked", plan.finish!!.run { floorLabel to wallLabel }); assertFalse(plan.finish!!.any)
        assertTrue(outlined()); assertEquals(PlanCatalog.floors.map { it.id }.toSet(), plan.floorPictures.keys); assertTrue(plan.floorPictures.values.all { fs.exists(it.toPath()) })
        app.plans.finishEveryRoom(); app.plans.pickWalls("no-such"); app.plans.pickFloor("no-such"); assertEquals(plain, fills())

        app.plans.pickFloor("walnut"); assertTrue(0x666B4A34 in fills()); app.plans.pickWalls("sage")
        assertEquals("Floor: Walnut" to "Walls: Sage", plan.finish!!.run { floorLabel to wallLabel })
        // Sliding through colors is one step to undo.
        app.plans.pickWalls("#112233"); app.plans.pickWalls("#112244"); app.plans.pickWalls("#AABBCC")
        assertEquals("#aabbcc" to true, plan.finish!!.wall!!.run { color to own })
        app.plans.undo(); assertEquals("Walls: Sage", plan.finish!!.wallLabel); app.plans.redo(); assertEquals("Walls: #AABBCC", plan.finish!!.wallLabel)
        app.plans.pickWalls("#010203"); app.plans.undo(); assertEquals("Walls: #AABBCC", plan.finish!!.wallLabel)

        touch(300, 150); assertFalse(plan.finish!!.any); app.plans.pickWalls("navy"); app.plans.pickWalls(null); assertFalse(plan.finish!!.any)
        touch(150, 120); app.plans.finishEveryRoom(); assertEquals("Every room now has this floor and wall color.", plan.said)
        touch(300, 150); assertEquals("Floor: Walnut" to "Walls: #AABBCC", plan.finish!!.run { floorLabel to wallLabel })
        app.plans.undo(); assertFalse(plan.finish!!.any)
        app.plans.letGo(); assertNull(plan.finish); assertFalse(outlined())
    }

    @Test fun aRenderHasTheFloorAndWallsPicked() = planning {
        app.plans.openFile("plan.json", """{"format":"decorait-layout","version":1,"state":{"unit":"ft","corners":[{"id":"a","x":0,"y":0},{"id":"b","x":600,"y":0},{"id":"c","x":600,"y":500},{"id":"d","x":0,"y":500}],"walls":[{"id":"1","startId":"a","endId":"b"},{"id":"2","startId":"b","endId":"c"},{"id":"3","startId":"c","endId":"d"},{"id":"4","startId":"d","endId":"a"}],"roomFinishes":{"room-300-250":{"floor":"walnut","wall":"sage"}}}}""".encodeToByteArray()); wait()
        app.rooms.open(); wait()
        assertTrue(render.facts.endsWith(". Walnut floor, sage walls"), render.facts)
        answers["HEAD /api/photos/*"] = { Reply(200, "") }
        answers["POST /api/jobs"] = { Reply(402, "{}") }
        app.rooms.render(); wait()
        assertEquals("the floor is dark walnut planks and the walls are painted sage (#a3b18f)", last("/api/jobs").json().str("finishes"))
    }

    // ── Buying ──────────────────────────────────────────────────────────────

    private val PurchaseModel.now get() = state.value
    private val World.sell get() = app.purchases
    private fun World.sent() = calls.filter { it.url.encodedPath == "/api/purchases" }.map { it.json() }
    private fun World.wait() { test.advanceTimeBy(30_000); test.runCurrent() }

    /** Signed in, on a server that takes this store's purchases. */
    private fun selling(stores: String = """["apple","google"]""", signedIn: Boolean = true, block: suspend World.() -> Unit) = runTest {
        World(this).also { w ->
            w.answers["GET /api/config"] = { Reply(200, """{"supabaseUrl":"https://supa.test","supabaseAnonKey":"anon","jobsEnabled":true,"storePurchases":$stores,"subscription":{"amount":1999,"monthlyLimit":50},"savedDesigns":{"free":10,"subscriber":200}}""") }
            w.answers["POST /api/purchases"] = { Reply(200, """{"credits":17}""") }
            runCurrent()
            if (signedIn) w.signIn()
        }.block()
    }

    @Test fun nothingIsSoldUntilTheServerTakesIt() = selling("""["apple"]""") {
        assertFalse(sell.now.sells); assertFalse(sell.open(Gate.PLANS)); assertFalse(sell.now.open)
        // The screens still say why, as before.
        app.plans.use(PlanTool.DOOR); assertTrue("subscription" in app.plans.state.value.said!!)
    }

    @Test fun buyingNeedsAnAccount() = selling(signedIn = false) { assertFalse(sell.open(Gate.PLANS)); assertFalse(sell.now.open) }

    @Test fun buyingTokens() = selling {
        var went = 0
        assertTrue(sell.outOfPremium { went += 1 }); test.runCurrent()
        assertEquals(listOf(10, 20, 50), sell.now.packs.map { it.tokens })
        assertEquals("price of 0", sell.now.planPrice)
        assertTrue("Tokens start at each of 50 each." in sell.now.words!!.cost, sell.now.words!!.cost)
        assertEquals("https://web.test/terms/", sell.now.termsUrl)
        answers["GET /api/credits"] = { Reply(200, """{"credits":17}""") }
        val pack = sell.now.packs.first()
        sell.buy(pack.id); sell.buy(pack.id); test.runCurrent()
        assertEquals(listOf(pack.id to USER), market.asked, "one press, one purchase, tied to this account")
        assertEquals(listOf("google", pack.id, "receipt 1"), sent().single().run { listOf(str("store"), str("product"), str("receipt")) })
        assertEquals(listOf("p1"), market.finished)
        assertEquals("10 tokens added." to "17 tokens", sell.now.done to state.balance)
        assertEquals(1, went); assertNull(sell.now.busy)
    }

    @Test fun thePlanUnlocksWhatItIncludes() = selling {
        app.plans.use(PlanTool.DOOR); assertTrue(sell.now.open); assertNull(app.plans.state.value.said)
        assertEquals("Unlock the full floor plan editor", sell.now.words!!.title); test.runCurrent()
        answers["POST /api/purchases"] = { answers["GET /api/subscription/usage"] = { Reply(200, """{"active":true,"used":0,"limit":50,"remaining":50}""") }; Reply(200, "{}") }
        sell.buy(Sale.PLAN); test.runCurrent()
        assertEquals("Your plan is active.", sell.now.done); assertTrue(app.plans.state.value.full)
        // It's not offered twice, and can be changed in this store.
        sell.close(); sell.open(Gate.PLANS); test.runCurrent()
        assertFalse(sell.now.words!!.showPlan); assertTrue(sell.now.planIsHere)
        sell.buy(Sale.PLAN); test.runCurrent()
        assertEquals(1, market.asked.size); assertEquals("This account already has the monthly plan.", sell.now.notice)
        // Finished with, so not sent again each time the app opens.
        sell.catchUp(); test.runCurrent(); assertEquals(1, sent().size)
    }

    @Test fun noMoneyIsTakenWhileTheServerIsAway() = selling {
        sell.open(Gate.PLANS); test.runCurrent()
        offline = true; sell.buy(sell.now.packs[0].id); test.runCurrent()
        assertTrue(market.asked.isEmpty()); assertNotNull(sell.now.error)
    }

    @Test fun whatWasPaidForIsNeverLost() = selling {
        sell.open(Gate.PLANS); test.runCurrent()
        market.closes = { offline = true; it() }
        sell.buy(sell.now.packs[1].id); wait()
        assertTrue(sell.now.canRetry && "You’ve paid" in sell.now.error!!, sell.now.error)
        assertTrue(market.finished.isEmpty(), "the store keeps it")
        // The app is closed, and opened again with a signal.
        offline = false
        val again = Decorait(engine, fs, "https://web.test", "/data".toPath(), store, images, FakeText, "/cache".toPath(), test.backgroundScope, true, StandardTestDispatcher(test.testScheduler), { null }, market) { clock }
        test.runCurrent()
        assertEquals(listOf("p1"), market.finished)
        again.purchases.catchUp(); test.runCurrent()
        assertEquals("receipt 1", sent().last().str("receipt")); assertTrue(market.kept.isEmpty())
    }

    @Test fun aServerThatWakesUpSlowlyIsWaitedFor() = selling {
        var tries = 0
        answers["POST /api/purchases"] = { tries += 1; if (tries < 3) Reply(503, """{"error":"Starting"}""") else Reply(200, "{}") }
        sell.open(Gate.PLANS); test.runCurrent(); sell.buy(sell.now.packs[0].id); test.runCurrent()
        assertNull(sell.now.error); assertEquals("Adding it to your account…", sell.now.busyWords)
        wait(); assertEquals("10 tokens added.", sell.now.done); assertEquals(3, tries)
    }

    @Test fun retryingAddsWhatWasPaidFor() = selling {
        answers["POST /api/purchases"] = { Reply(503, "{}") }
        sell.open(Gate.PLANS); test.runCurrent(); sell.buy(sell.now.packs[2].id); wait()
        assertTrue(sell.now.canRetry)
        answers["POST /api/purchases"] = { Reply(200, "{}") }
        sell.retry(); test.runCurrent(); assertEquals("50 tokens added.", sell.now.done)
    }

    @Test fun aPurchaseGoesOnlyToWhoBoughtIt() = selling {
        market.kept += StorePurchase("x", Sale.PLAN, "theirs", "99999999-2222-4333-8444-555555555555", false)
        sell.catchUp(); test.runCurrent()
        sell.open(Gate.PLANS); sell.restore(); test.runCurrent()
        assertTrue(sent().isEmpty() && market.finished.isEmpty()); assertTrue("another DecorAIt account" in sell.now.error!!)
        // The server can know better than the phone.
        market.kept.clear(); market.kept += StorePurchase("y", Sale.PLAN, "whose", null, true)
        answers["POST /api/purchases"] = { Reply(409, """{"error":"No","code":"OTHER_ACCOUNT"}""") }
        sell.restore(); test.runCurrent(); assertTrue("another DecorAIt account" in sell.now.error!!)
    }

    @Test fun waitingForAParent() = selling {
        sell.open(Gate.PLANS); test.runCurrent()
        market.result = BuyResult.PENDING; sell.buy(sell.now.packs[0].id); test.runCurrent()
        assertTrue("waiting for approval" in sell.now.notice!!); assertTrue(sent().isEmpty())
        // They agree later, with the app open.
        sell.close(); market.sold(StorePurchase("late", sell.now.packs[0].id, "r", USER.uppercase(), false)); test.runCurrent()
        assertEquals(listOf("late"), market.finished)
    }

    @Test fun changingTheirMindSaysNothing() = selling {
        sell.open(Gate.PLANS); test.runCurrent()
        market.result = BuyResult.CANCELLED; sell.buy(sell.now.packs[0].id); test.runCurrent()
        assertEquals(listOf(null, null, null, null), sell.now.run { listOf(busy, error, notice, done) })
        market.result = BuyResult.FAILED; sell.buy(sell.now.packs[0].id); test.runCurrent()
        assertTrue("weren’t charged" in sell.now.error!!)
    }

    @Test fun aRefusedPurchaseStaysWithTheStore() = selling {
        answers["POST /api/purchases"] = { Reply(422, """{"error":"No","code":"INVALID_PURCHASE"}""") }
        sell.open(Gate.PLANS); test.runCurrent(); sell.buy(sell.now.packs[0].id); wait()
        assertEquals(1, sent().size); assertTrue(market.finished.isEmpty()); assertTrue("couldn’t confirm" in sell.now.error!!)
    }

    @Test fun restoring() = selling {
        sell.open(Gate.PLANS); sell.restore(); test.runCurrent(); assertTrue("nothing to restore" in sell.now.notice!!)
        market.reachable = false; sell.restore(); test.runCurrent(); assertTrue("can’t be reached" in sell.now.error!!)
        market.reachable = true; market.kept += StorePurchase("old", Sale.PLAN, "plan", null, true)
        sell.restore(); test.runCurrent()
        assertEquals("Your plan is active." to "plan", sell.now.done to sent().single().str("receipt"))
    }

    @Test fun closingTheSheetDoesntStopWhatWasBought() = selling {
        var close = {}
        market.closes = { close = it }
        sell.open(Gate.PLANS); test.runCurrent(); sell.buy(sell.now.packs[0].id); test.runCurrent()
        sell.close(); close(); test.runCurrent()
        assertEquals(listOf("p1"), market.finished); assertFalse(sell.now.open)
    }

    @Test fun signingOutClosesTheSheet() = selling { sell.open(Gate.PLANS); test.runCurrent(); app.account.signOut(); test.runCurrent(); assertFalse(sell.now.open) }

    @Test fun aStoreWithNothingOnSaleSaysSo() = selling {
        market.onSale = false; sell.open(Gate.LIBRARY); test.runCurrent()
        assertTrue(sell.now.nothingOnSale); assertEquals("The plan includes 50 premium designs.", sell.now.words!!.cost)
    }
}
