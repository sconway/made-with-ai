package app.decorait.core

import app.decorait.core.auth.Session
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import app.decorait.core.net.AppConfig
import app.decorait.core.sell.BuyResult
import app.decorait.core.sell.Gate
import app.decorait.core.sell.GateWords
import app.decorait.core.sell.Sale
import app.decorait.core.sell.StoreFront
import app.decorait.core.sell.StoreProduct
import app.decorait.core.sell.StorePurchase
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.coroutines.resume

data class PackOffer(val id: String, val tokens: Int, val price: String) {
    val name get() = "$tokens tokens"
}

data class PurchaseState(
    /** This server takes purchases from this phone's store. Until then there is nothing to buy, or to see about it. */
    val sells: Boolean = false,
    val open: Boolean = false,
    val signedIn: Boolean = false,
    val words: GateWords? = null,
    val balance: String? = null,
    val packs: List<PackOffer> = emptyList(),
    /** The monthly plan's price. */
    val planPrice: String? = null,
    /** "Renews every month until you cancel…" */
    val planTerms: String = "",
    val subscribed: Boolean = false,
    /** The plan belongs to this phone's store account, so it can be changed there. */
    val planIsHere: Boolean = false,
    val loading: Boolean = false,
    /** What is being bought, or [RESTORING]. */
    val busy: String? = null,
    /** What it's doing about it. */
    val busyWords: String = "",
    val error: String? = null,
    val notice: String? = null,
    /** Paid for, and not on the account yet. */
    val canRetry: Boolean = false,
    /** It's done: what they have now. */
    val done: String? = null,
    val termsUrl: String = "",
    val privacyUrl: String = "",
) {
    val nothingOnSale get() = !loading && packs.isEmpty() && planPrice == null

    companion object { const val RESTORING = "restoring" }
}

/**
 * Tokens and the monthly plan, bought in the phone's own store. The server
 * checks each purchase with the store and puts it on the account; only then is
 * the store told it was handed over. Until that it stays with the store, which
 * offers it again: no crash or lost signal can lose something paid for.
 */
class PurchaseModel internal constructor(
    private val scope: CoroutineScope,
    private val session: StateFlow<Session?>,
    private val account: StateFlow<AccountState>,
    private val api: Api,
    private val config: suspend () -> AppConfig,
    private val words: Words,
    private val store: StoreFront?,
    site: String,
    private val refreshAccount: () -> Unit,
) {
    private val _state = MutableStateFlow(PurchaseState(
        planTerms = "Renews every month until you cancel. Cancel any time in ${store?.title}, up to a day before it renews.",
        termsUrl = "$site/terms/", privacyUrl = "$site/privacy/",
    ))
    val state: StateFlow<PurchaseState> = _state.asStateFlow()
    private var gate = Gate.PLANS
    private var offered = AppConfig()
    private var products = emptyList<StoreProduct>()
    private var loading: Job? = null
    /** What they were about to do. */
    private var then: (() -> Unit)? = null
    /** Handed over since the app started. */
    private val handedOver = mutableSetOf<String>()
    private val handing = Mutex()
    /** Bought while the store's sheet was up. */
    private val arrived = mutableListOf<StorePurchase>()

    private enum class Handed { ADDED, WAITING, NOT_PAID, OTHERS, REFUSED }

    init {
        if (store != null) {
            // While the store's sheet is up, buy() deals with what arrives.
            store.watch { purchase -> if (_state.value.busy == null) scope.launch { handOver(purchase) } else arrived += purchase }
            scope.launch {
                var user: String? = null
                account.collect { a ->
                    _state.update { it.copy(signedIn = a.signedIn, balance = a.balance, subscribed = a.subscribed) }
                    if (_state.value.open) show()
                    if (a.email != user) { user = a.email; if (user == null) close() else catchUp() }
                }
            }
        }
    }
    /**
     * The app opened or came back: hand over what was paid for and never
     * arrived, such as something a parent has agreed to since.
     */
    fun catchUp() {
        val store = store ?: return
        scope.launch {
            if (!sells()) return@launch
            if (session.value == null || _state.value.busy != null) return@launch
            ask(store::owned, false)?.filter { !it.finished }?.forEach { handOver(it) }
        }
    }

    private suspend fun sells(): Boolean {
        offered = try { config() } catch (_: ApiException) { return _state.value.sells }
        val sells = store?.name in offered.storePurchases
        _state.update { it.copy(sells = sells) }
        return sells
    }

    /** Premium designs have run out. false: nothing is on sale, so the screen has to say so itself. */
    fun outOfPremium(then: (() -> Unit)? = null) = open(if (account.value.subscribed) Gate.MONTHLY_LIMIT else Gate.PREMIUM, then)

    /** @param then what they were about to do, done once it's paid for */
    fun open(gate: Gate, then: (() -> Unit)? = null): Boolean {
        val s = _state.value
        if (!s.sells || !s.signedIn) return false
        if (s.busy != null) { _state.update { it.copy(open = true) }; return true }
        this.gate = gate
        this.then = then
        _state.update { it.copy(open = true, loading = true, error = null, notice = null, canRetry = false, done = null) }
        show()
        refreshAccount()
        loading?.cancel()
        loading = scope.launch {
            products = ask<List<String>, List<StoreProduct>>(store!!::products, Sale.ids.toList())
            val here = ask(store::owned, false).orEmpty().any { it.productId == Sale.PLAN && !it.pending }
            _state.update { it.copy(loading = false, planIsHere = here) }
            show()
        }
        return true
    }

    private fun show() = _state.update {
        val packs = products.filter { p -> Sale.tokens(p.id) > 0 }.sortedBy { p -> Sale.tokens(p.id) }
        val plan = products.find { p -> p.id == Sale.PLAN }?.price
        it.copy(
            packs = packs.map { p -> PackOffer(p.id, Sale.tokens(p.id), p.price) }, planPrice = plan,
            // The largest pack is the cheapest for each token.
            words = GateWords.of(gate, packs.lastOrNull()?.each, plan, offered.subscription.monthlyLimit, offered.savedDesigns.free, offered.savedDesigns.subscriber, it.subscribed, words.nextMonth()),
        )
    }

    /** The store's own sheet asks the rest, and can be closed without buying. */
    fun buy(id: String) {
        val store = store ?: return
        val user = session.value?.userId ?: return
        if (_state.value.busy != null || products.none { it.id == id }) return
        busy(id, "Opening ${store.title}…") {
            // Never take money the account can't be given: is the server there, and is there a plan already?
            val usage = try { api.planUsage() } catch (e: ApiException) { return@busy problem(e.message) }
            if (id == Sale.PLAN && usage.active) {
                refreshAccount()
                return@busy _state.update { it.copy(notice = "This account already has the monthly plan.") }
            }
            arrived.clear()
            when (ask<BuyResult> { answer -> store.buy(id, user, answer) }) {
                BuyResult.CANCELLED -> {}
                BuyResult.PENDING -> _state.update { it.copy(notice = NOT_PAID) }
                BuyResult.FAILED -> problem("${store.title.replaceFirstChar(Char::uppercase)} couldn’t complete that, and you weren’t charged. Please try again.")
                BuyResult.ALREADY_OWNED -> bring(id)
                BuyResult.BOUGHT -> {
                    _state.update { it.copy(busyWords = "Adding it to your account…") }
                    val bought = arrived.toList().also { arrived.clear() }
                    if (bought.isEmpty()) bring(id) else tell(bought.map { it to patiently(it) }, id)
                }
            }
        }
    }

    /** Something was paid for and is still with the store: add it. */
    fun retry() {
        if (_state.value.busy == null) busy(PurchaseState.RESTORING, "Adding it to your account…") { bring(null) }
    }

    private suspend fun bring(id: String?) {
        val waiting = ask(store!!::owned, false) ?: return problem(NO_STORE)
        tell(waiting.filter { !it.finished || it.productId == id }.map { it to handOver(it, again = it.finished) }, id)
    }

    /** "Restore purchases": a plan bought on another phone, or before this one was set up. */
    fun restore() {
        val store = store ?: return
        if (_state.value.busy != null || session.value == null) return
        busy(PurchaseState.RESTORING, "Looking for your purchases…") {
            val found = ask(store::owned, true) ?: return@busy problem(NO_STORE)
            if (found.isEmpty()) return@busy _state.update { it.copy(notice = "There’s nothing to restore on this store account. Tokens you’ve bought are on your DecorAIt account already.") }
            tell(found.map { it to handOver(it, again = true) }, null)
        }
    }

    fun close() {
        // What's being bought carries on, and arrives without the sheet.
        loading?.cancel()
        _state.update { it.copy(open = false, loading = false, done = null, error = null, notice = null, canRetry = false) }
        if (_state.value.busy == null) then = null
    }

    private fun busy(id: String, words: String, block: suspend () -> Unit) {
        _state.update { it.copy(busy = id, busyWords = words, error = null, notice = null, canRetry = false, done = null) }
        scope.launch {
            try { block() } finally {
                _state.update { it.copy(busy = null) }
                arrived.toList().also { arrived.clear() }.forEach { handOver(it) }
            }
        }
    }

    private fun problem(text: String, canRetry: Boolean = false) = _state.update { it.copy(error = text, canRetry = canRetry) }

    /** Say how it went. If something is missing, that comes first. */
    private fun tell(handed: List<Pair<StorePurchase, Handed>>, id: String?) {
        val how = handed.map { it.second }
        when {
            Handed.WAITING in how -> problem("You’ve paid, but it isn’t on your account yet. We’ll keep trying each time you open the app.", canRetry = true)
            Handed.REFUSED in how -> problem("We couldn’t confirm that purchase with ${store?.title}. We’ll check again next time you open the app.", canRetry = true)
            Handed.ADDED in how -> {
                val tokens = handed.filter { it.second == Handed.ADDED && !it.first.finished }.sumOf { Sale.tokens(it.first.productId) }
                val plan = handed.any { it.second == Handed.ADDED && it.first.productId == Sale.PLAN }
                _state.update { it.copy(done = listOfNotNull("Your plan is active.".takeIf { plan }, "$tokens tokens added.".takeIf { tokens > 0 }).joinToString(" ").ifEmpty { "Your purchases are on your account." }) }
                then?.invoke()
                then = null
            }
            Handed.OTHERS in how -> problem("That was bought with another DecorAIt account. Sign in to that one to use it.")
            Handed.NOT_PAID in how -> _state.update { it.copy(notice = NOT_PAID) }
            else -> _state.update { it.copy(notice = if (id == null) "Everything you’ve bought is on your account." else "That’s already on your account.") }
        }
    }

    /** A server waking up, or a moment without signal, shouldn't worry someone who has just paid. */
    private suspend fun patiently(purchase: StorePurchase): Handed {
        for (wait in listOf(2_000L, 6_000L)) {
            val how = handOver(purchase)
            if (how != Handed.WAITING) return how
            delay(wait)
        }
        return handOver(purchase)
    }

    /** @param again send it even if it was handed over before: another phone, another time */
    private suspend fun handOver(purchase: StorePurchase, again: Boolean = false): Handed = handing.withLock {
        val user = session.value?.userId ?: return Handed.WAITING
        if (purchase.pending) return Handed.NOT_PAID
        // Never onto whoever happens to be signed in now.
        if (purchase.account != null && !purchase.account.equals(user, ignoreCase = true)) return Handed.OTHERS
        if (!again && purchase.id in handedOver) return Handed.ADDED
        try {
            api.handOver(store!!.name, purchase.productId, purchase.receipt)
        } catch (e: ApiException) {
            return when {
                e.code == "OTHER_ACCOUNT" -> Handed.OTHERS
                e.code == "NOT_PAID" -> Handed.NOT_PAID
                e.code == "INVALID_PURCHASE" -> Handed.REFUSED
                else -> Handed.WAITING
            }
        }
        // If this fails it's sent again another time, and the server knows it.
        if (purchase.finished || ask(store::finish, purchase)) handedOver += purchase.id
        refreshAccount()
        Handed.ADDED
    }

    private suspend fun <A> ask(call: ((A) -> Unit) -> Unit): A = suspendCancellableCoroutine { c -> call { if (c.isActive) c.resume(it) } }
    private suspend fun <Q, A> ask(call: (Q, (A) -> Unit) -> Unit, question: Q): A = ask { answer -> call(question, answer) }

    private companion object {
        const val NOT_PAID = "It’s waiting for approval or payment. We’ll add it to your account as soon as that’s done."
        const val NO_STORE = "The store can’t be reached. Check your connection and that you’re signed in to it, then try again."
    }
}
