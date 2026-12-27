package app.decorait.core

import app.decorait.core.auth.Auth
import app.decorait.core.auth.SignUpResult
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.AppConfig
import app.decorait.core.net.PlanUsage
import app.decorait.core.store.JsonFile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Serializable
internal data class AccountDetails(val userId: String, val credits: Int, val plan: PlanUsage)

/** Where a plan bought in a phone's store is cancelled. */
data class StorePage(val name: String, val url: String) {
    internal companion object {
        val all = mapOf(
            "apple" to StorePage("the App Store", "https://apps.apple.com/account/subscriptions"),
            "google" to StorePage("Google Play", "https://play.google.com/store/account/subscriptions"),
        )
    }
}

/** Which form the sign-in screen shows. */
enum class SignInStep { SIGN_IN, SIGN_UP, CHECK_EMAIL, ALREADY_REGISTERED }

data class AccountState(
    val signedIn: Boolean = false,
    val email: String? = null,
    /** "7 tokens", or the plan's "12 of 50 premium designs left this month". null until known. */
    val balance: String? = null,
    /** Premium designs they can make now. */
    val premiumLeft: Int = 0,
    /** Has a plan that's paid for: floor plans need one. */
    val subscribed: Boolean = false,
    val step: SignInStep = SignInStep.SIGN_IN,
    /** Google and Apple, when the server has them set up. */
    val providers: List<String> = emptyList(),
    val busy: Boolean = false,
    val error: String? = null,
    val notice: String? = null,
    /** They've just deleted their account; [notice] says so. */
    val deleted: Boolean = false,
    /** The account is deleted, but these stores still bill for its plan. */
    val stillBilled: List<StorePage> = emptyList(),
    /** The email isn't confirmed yet, so "Resend verification email" is worth showing. */
    val canResend: Boolean = false,
    /** Set once, for the app to open in the system browser; then call [AccountModel.browserOpened]. */
    val openInBrowser: String? = null,
)

/** Signing up, in and out, and what the account has. Drawn by both apps. */
class AccountModel internal constructor(
    private val scope: CoroutineScope,
    private val auth: Auth,
    private val api: Api,
    private val config: suspend () -> AppConfig,
    private val cache: JsonFile<AccountDetails>,
    private val forgetRoom: suspend () -> Unit,
) {
    private val _state = MutableStateFlow(AccountState())
    val state: StateFlow<AccountState> = _state.asStateFlow()
    private var pendingEmail = ""
    private var refreshing: Job? = null
    /** Asked to delete this account, and never heard back. */
    private var maybeDeleted: String? = null

    init {
        scope.launch {
            var userId: String? = null
            auth.session.collect { session ->
                _state.update { it.copy(signedIn = session != null, email = session?.email) }
                if (session?.userId == userId) return@collect // only a new token
                val before = userId
                userId = session?.userId
                refreshing?.cancel()
                if (session == null) {
                    cache.delete()
                    if (before != null && maybeDeleted == before) {
                        maybeDeleted = null
                        forgetRoom()
                        deleted(if (_state.value.subscribed) StorePage.all.values.toList() else emptyList(), "You’re signed out because your account was deleted. If you can still sign in, delete it again." + if (_state.value.subscribed) " If you bought your monthly plan in an app, cancel it in that store to stop paying." else "")
                    }
                    _state.update { it.copy(balance = null, premiumLeft = 0, subscribed = false) }
                } else {
                    // Last time's numbers at once, then the server's.
                    val last = cache.read()?.takeIf { it.userId == session.userId }
                    _state.update { it.copy(balance = last?.let { d -> balance(d.credits, d.plan) }, premiumLeft = last?.let { d -> left(d.credits, d.plan) } ?: 0, subscribed = last?.plan?.active == true, step = SignInStep.SIGN_IN, error = null, notice = null, deleted = false, stillBilled = emptyList(), canResend = false) }
                    refresh()
                }
            }
        }
        scope.launch { loadProviders() }
    }

    private suspend fun loadProviders() {
        try {
            val offered = config().oauthProviders
            _state.update { it.copy(providers = offered) }
        } catch (_: ApiException) { /* email still works, and says why if it doesn't */ }
    }

    /** Ask again what the account has: on opening the app or the account screen. */
    fun refresh() {
        val user = auth.session.value?.userId ?: return
        refreshing?.cancel()
        refreshing = scope.launch {
            try {
                val plan = api.planUsage()
                val credits = api.credits()
                if (auth.session.value?.userId != user) return@launch
                cache.write(AccountDetails(user, credits, plan))
                _state.update { it.copy(balance = balance(credits, plan), premiumLeft = left(credits, plan), subscribed = plan.active) }
            } catch (_: ApiException) { /* what's shown stays */ }
        }
    }

    fun show(step: SignInStep) = _state.update { it.copy(step = step, error = null, notice = null, deleted = false, stillBilled = emptyList(), canResend = false) }

    fun signIn(email: String, password: String) {
        if (email.isBlank() || password.isEmpty()) return fail("Enter your email and password.")
        attempt {
            pendingEmail = email.trim()
            try {
                auth.signIn(email, password)
            } catch (e: ApiException) {
                if (e.code == "email_not_confirmed" || "not confirmed" in e.message.lowercase()) _state.update { it.copy(canResend = true) }
                throw e
            }
        }
    }

    fun signUp(email: String, password: String, confirm: String) {
        if (email.isBlank() || password.isEmpty()) return fail("Enter your email and a password.")
        if (password.length < 6) return fail("Use at least 6 characters for your password.")
        if (password != confirm) return fail("Passwords do not match")
        attempt {
            pendingEmail = email.trim()
            when (auth.signUp(email, password)) {
                SignUpResult.SignedIn -> Unit
                SignUpResult.ConfirmEmail -> _state.update { it.copy(step = SignInStep.CHECK_EMAIL, notice = "We sent a link to $pendingEmail. Open it, then sign in here.") }
                SignUpResult.AlreadyRegistered -> _state.update { it.copy(step = SignInStep.ALREADY_REGISTERED, notice = "$pendingEmail already has an account.") }
            }
        }
    }

    fun resendConfirmation() = attempt {
        auth.resendConfirmation(pendingEmail)
        _state.update { it.copy(notice = "Verification email sent. Check your inbox and spam folder.") }
    }

    fun emailSignInLink() = attempt {
        auth.emailSignInLink(pendingEmail)
        _state.update { it.copy(notice = "Check your email for a sign-in link, and open it on this device.") }
    }

    fun continueWith(provider: String) = attempt {
        val url = auth.providerUrl(provider)
        _state.update { it.copy(openInBrowser = url) }
    }

    fun browserOpened() = _state.update { it.copy(openInBrowser = null) }

    /** The app was opened by a link. */
    fun opened(url: String) = attempt { auth.finish(url) }

    /** Signing out also clears the room on this phone, as it does on the web. */
    fun signOut() = attempt {
        maybeDeleted = null
        forgetRoom()
        auth.signOut()
    }

    /** What to tell them before they delete it. */
    val deleteWarning: String get() = "This deletes your designs, rooms, floor plans, woodworking projects, shared links and unused tokens from every device, for good. It can’t be undone." +
        if (_state.value.subscribed) "\n\nIf you bought your monthly plan in the App Store or Google Play, cancel it there too, or you’ll keep paying for it." else ""

    /** After they've confirmed. The phone is only cleared once the server has deleted everything. */
    fun deleteAccount() {
        val user = auth.session.value?.userId ?: return
        attempt {
            _state.update { it.copy(notice = "Deleting your account…") }
            val stores = try {
                api.deleteAccount()
            } catch (e: ApiException) {
                // The first try worked and only its answer was lost: the session's end says so.
                if (auth.session.value == null && maybeDeleted == user) return@attempt
                _state.update { it.copy(notice = null) }
                if (e.status != null) throw e
                maybeDeleted = user
                throw ApiException(null, e.code, "We couldn’t confirm that your account was deleted. Check your connection, then try again to finish.")
            }
            maybeDeleted = null
            forgetRoom()
            auth.signOut()
            val billed = stores.mapNotNull { StorePage.all[it] }
            deleted(billed, "Your account is deleted." + if (billed.isEmpty()) "" else " Your monthly plan is still being billed by ${billed.joinToString(" and ") { it.name }}. Cancel it there to stop paying.")
        }
    }

    private fun deleted(billed: List<StorePage>, notice: String) = _state.update { it.copy(step = SignInStep.SIGN_IN, error = null, deleted = true, stillBilled = billed, notice = notice) }

    private fun fail(message: String) = _state.update { it.copy(error = message) }

    private fun attempt(block: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null, notice = null, deleted = false, stillBilled = emptyList(), canResend = false) }
        scope.launch {
            try {
                block()
            } catch (e: ApiException) {
                fail(e.message)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    private fun left(credits: Int, plan: PlanUsage) = if (plan.active) plan.remaining else credits

    private fun balance(credits: Int, plan: PlanUsage): String =
        if (plan.active) "${plan.remaining} of ${plan.limit} premium designs left this month"
        else "$credits ${if (credits == 1) "token" else "tokens"}"
}
