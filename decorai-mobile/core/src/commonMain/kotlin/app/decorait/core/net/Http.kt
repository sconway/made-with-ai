package app.decorait.core.net

import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.timeout
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.request
import io.ktor.client.request.url
import io.ktor.client.statement.bodyAsBytes
import io.ktor.client.statement.bodyAsText
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

internal val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

/**
 * A request that didn't work. [status] is null when no answer came (offline,
 * timed out); [code] is the server's own, such as DAILY_FREE_LIMIT.
 * [message] can be shown as it is.
 */
class ApiException(val status: Int?, val code: String?, override val message: String, val body: JsonObject? = null) : Exception(message) {
    val isOffline get() = status == null
}

private const val OFFLINE = "Can’t reach DecorAIt. Check your connection and try again."

internal class Answer(val status: Int, val body: JsonElement)

/** Shared by the DecorAIt server and Supabase sign-in: one place that knows what a failure looks like. */
internal class Http(engine: HttpClientEngine) {
    private val client = HttpClient(engine) {
        expectSuccess = false
        install(HttpTimeout) {
            connectTimeoutMillis = 15_000
            requestTimeoutMillis = 45_000
        }
    }

    /** @throws ApiException for anything but a 2xx */
    suspend fun send(build: HttpRequestBuilder.() -> Unit): JsonElement {
        val answer = attempt(build)
        if (answer.status in 200..299) return answer.body
        val body = answer.body as? JsonObject
        fun field(vararg names: String) = names.firstNotNullOfOrNull { (body?.get(it) as? JsonPrimitive)?.takeIf { p -> p.isString }?.contentOrNull }
        val fallback = if (answer.status == 429) "Too many tries. Please wait a moment." else "Something went wrong. Please try again."
        throw ApiException(
            answer.status,
            field("error_code", "code"),
            // Supabase says "msg" or "error_description"; our server says "error".
            field("msg", "error_description", "error", "message") ?: fallback,
            body,
        )
    }

    /** A picture, from an address that needs no sign-in of its own. */
    suspend fun bytes(address: String): ByteArray = try {
        val response = client.request { url(address); timeout { requestTimeoutMillis = 120_000 } }
        // The address runs out; asking for the job again gives a new one.
        if (!response.status.isSuccess()) throw ApiException(null, "NO_PICTURE", "The picture didn’t arrive. Please try again.")
        response.bodyAsBytes()
    } catch (e: CancellationException) {
        throw e
    } catch (e: ApiException) {
        throw e
    } catch (e: Exception) {
        throw ApiException(null, null, OFFLINE)
    }

    suspend fun attempt(build: HttpRequestBuilder.() -> Unit): Answer {
        try {
            val response = client.request(build)
            val text = response.bodyAsText()
            val body = runCatching { json.parseToJsonElement(text) }.getOrElse {
                // A Wi-Fi sign-in page, or a proxy's error: a 200, but not from us.
                if (response.status.isSuccess() && text.isNotBlank()) throw ApiException(null, "NOT_JSON", OFFLINE)
                JsonNull
            }
            return Answer(response.status.value, body)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            throw e
        } catch (e: Exception) {
            throw ApiException(null, null, OFFLINE)
        }
    }
}
