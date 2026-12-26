package app.decorait.core.auth

import app.decorait.core.net.ApiException
import app.decorait.core.net.AppConfig
import app.decorait.core.net.Http
import app.decorait.core.net.json
import io.ktor.client.request.header
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.URLBuilder
import io.ktor.http.contentType
import io.ktor.http.parseQueryString
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okio.ByteString.Companion.encodeUtf8
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

/** Small secrets, kept by the system: Keychain on iOS, a Keystore key on Android. */
interface SecureStore {
    fun read(key: String): String?
    /** null removes it. */
    fun write(key: String, value: String?)
}

@Serializable
data class Session(
    val accessToken: String,
    val refreshToken: String,
    /** Seconds since 1970. */
    val expiresAt: Long,
    val userId: String,
    val email: String? = null,
    val emailConfirmed: Boolean = false,
)

sealed class SignUpResult {
    data object SignedIn : SignUpResult()
    /** An email is on its way; they sign in once they've opened it. */
    data object ConfirmEmail : SignUpResult()
    data object AlreadyRegistered : SignUpResult()
}

/** The page the browser comes back to. It must be in Supabase's redirect allow-list. */
const val AUTH_CALLBACK = "app.decorait://auth"

/**
 * Sign-in with the web app's own accounts: Supabase's auth API, called
 * directly. Links and one-tap providers use PKCE, so a code caught by another
 * app that claims the same address is worth nothing without this phone.
 */
class Auth internal constructor(
    private val http: Http,
    private val webUrl: String,
    private val store: SecureStore,
    private val config: suspend () -> AppConfig,
    private val nowSeconds: () -> Long,
) {
    private val lock = Mutex()
    private val _session = MutableStateFlow(load())
    val session: StateFlow<Session?> = _session.asStateFlow()

    private fun load(): Session? = store.read(SESSION)?.let { runCatching { json.decodeFromString<Session>(it) }.getOrNull() }

    private fun keep(session: Session?) {
        store.write(SESSION, session?.let { json.encodeToString(Session.serializer(), it) })
        _session.value = session
    }

    private suspend fun post(path: String, body: JsonObject, redirectTo: String? = null, bearer: String? = null): JsonElement {
        val c = config()
        if (c.supabaseUrl.isEmpty()) throw ApiException(503, "AUTH_OFF", "Sign-in is unavailable right now. Please try again later.")
        return http.send {
            method = HttpMethod.Post
            url("${c.supabaseUrl}/auth/v1/$path")
            redirectTo?.let { url.parameters.append("redirect_to", it) }
            header("apikey", c.supabaseAnonKey)
            bearer?.let { header("Authorization", "Bearer $it") }
            contentType(ContentType.Application.Json)
            setBody(body.toString())
        }
    }

    suspend fun signIn(email: String, password: String) {
        val answer = post("token?grant_type=password", buildJsonObject { put("email", email.trim()); put("password", password) })
        lock.withLock { keep(sessionFrom(answer)) }
    }

    suspend fun signUp(email: String, password: String): SignUpResult {
        val answer = try {
            // The link opens the website: it may be opened on another device,
            // and confirming works from any of them.
            post("signup", buildJsonObject { put("email", email.trim()); put("password", password) }, redirectTo = webUrl)
        } catch (e: ApiException) {
            val m = e.message.lowercase()
            if (e.code in setOf("user_already_exists", "email_exists") || "already registered" in m || "already exists" in m) return SignUpResult.AlreadyRegistered
            throw e
        }
        if ("access_token" in answer.jsonObject) {
            lock.withLock { keep(sessionFrom(answer)) }
            return SignUpResult.SignedIn
        }
        // For an address that has an account, Supabase answers as if it worked, with no identities.
        val identities = answer.jsonObject["identities"] as? JsonArray
        return if (identities != null && identities.isEmpty()) SignUpResult.AlreadyRegistered else SignUpResult.ConfirmEmail
    }

    suspend fun resendConfirmation(email: String) {
        post("resend", buildJsonObject { put("type", "signup"); put("email", email.trim()) }, redirectTo = webUrl)
    }

    /** Email a sign-in link that comes back to this app, on this phone. */
    suspend fun emailSignInLink(email: String) {
        val challenge = newChallenge()
        post("otp", buildJsonObject {
            put("email", email.trim())
            put("create_user", false)
            put("code_challenge", challenge)
            put("code_challenge_method", "s256")
        }, redirectTo = AUTH_CALLBACK)
    }

    /** The page to open in the system browser for "Continue with Google" or Apple. */
    suspend fun providerUrl(provider: String): String {
        val c = config()
        if (provider !in c.oauthProviders) throw ApiException(400, "PROVIDER_OFF", "That sign-in isn’t available.")
        val challenge = newChallenge()
        return URLBuilder("${c.supabaseUrl}/auth/v1/authorize").apply {
            parameters.append("provider", provider)
            parameters.append("redirect_to", AUTH_CALLBACK)
            parameters.append("code_challenge", challenge)
            parameters.append("code_challenge_method", "s256")
        }.buildString()
    }

    /**
     * The browser came back to [AUTH_CALLBACK].
     * @return false if [url] isn't that address
     */
    suspend fun finish(url: String): Boolean {
        if (url != AUTH_CALLBACK && !url.startsWith("$AUTH_CALLBACK?") && !url.startsWith("$AUTH_CALLBACK#") && !url.startsWith("$AUTH_CALLBACK/")) return false
        val query = parseQueryString(url.substringAfter('?', "").substringBefore('#'))
        val fragment = parseQueryString(url.substringAfter('#', ""))
        (query["error_description"] ?: fragment["error_description"])?.let { throw ApiException(400, query["error_code"] ?: fragment["error_code"], it) }
        val code = query["code"] ?: throw ApiException(400, "NO_CODE", "Sign-in didn’t finish. Please try again.")
        val verifier = store.read(VERIFIER)
            ?: throw ApiException(400, "NO_VERIFIER", "This link was asked for on another device. Ask for a new one here.")
        val answer = post("token?grant_type=pkce", buildJsonObject { put("auth_code", code); put("code_verifier", verifier) })
        store.write(VERIFIER, null)
        lock.withLock { keep(sessionFrom(answer)) }
        return true
    }

    /** Signs out here only. Works offline: the account's token is forgotten either way. */
    suspend fun signOut() {
        val token = lock.withLock { _session.value?.accessToken.also { keep(null) } } ?: return
        store.write(VERIFIER, null)
        try {
            post("logout?scope=local", buildJsonObject { }, bearer = token)
        } catch (_: ApiException) { /* it runs out by itself within the hour */ }
    }

    /**
     * A token that's good for at least a minute, or null when signed out.
     * Refresh tokens work once, so only one refresh runs at a time and
     * everyone waiting gets its result.
     * @param rejected a token the server just refused
     */
    suspend fun accessToken(rejected: String? = null): String? = lock.withLock {
        val s = _session.value ?: return null
        if (s.accessToken != rejected && s.expiresAt - nowSeconds() > 60) return s.accessToken
        try {
            val fresh = sessionFrom(post("token?grant_type=refresh_token", buildJsonObject { put("refresh_token", s.refreshToken) }))
            keep(fresh)
            fresh.accessToken
        } catch (e: ApiException) {
            // Refused: they are signed out. Anything else (offline, a busy
            // server) must not cost them their sign-in.
            if (e.status == 400 || e.status == 401 || e.status == 403) { keep(null); return null }
            throw e
        }
    }

    private fun sessionFrom(answer: JsonElement): Session {
        val o = answer.jsonObject
        val user = o["user"] as? JsonObject
        fun JsonObject.text(k: String) = (get(k) as? JsonPrimitive)?.contentOrNull
        val access = o.text("access_token")
        val refresh = o.text("refresh_token")
        val id = user?.text("id")
        if (access == null || refresh == null || id == null) throw ApiException(502, "BAD_SESSION", "Sign-in didn’t finish. Please try again.")
        return Session(
            access, refresh,
            // By this phone's clock, which may not agree with the server's.
            nowSeconds() + ((o["expires_in"] as? JsonPrimitive)?.longOrNull ?: 3600),
            id, user.text("email"),
            user.text("email_confirmed_at") != null || user.text("confirmed_at") != null,
        )
    }

    @OptIn(ExperimentalUuidApi::class)
    private fun newChallenge(): String {
        // Two random UUIDs: 64 characters, 244 bits from the system's secure source.
        val verifier = Uuid.random().toHexString() + Uuid.random().toHexString()
        store.write(VERIFIER, verifier)
        return challengeFor(verifier)
    }

    internal companion object {
        const val SESSION = "session"
        const val VERIFIER = "pkce-verifier"
        fun challengeFor(verifier: String) = verifier.encodeUtf8().sha256().base64Url().trimEnd('=')
    }
}
