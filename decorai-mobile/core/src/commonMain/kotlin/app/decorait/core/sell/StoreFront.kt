package app.decorait.core.sell

/** One thing on sale, at the store's own price. */
class StoreProduct(
    val id: String,
    /** As the store writes it: "$4.99". */
    val price: String,
    /** What one of [Sale.tokens] costs, for a pack: "$0.39". */
    val each: String? = null,
)

/**
 * Something paid for, or about to be.
 * @param id the store's own for this purchase
 * @param receipt what the server checks with the store
 * @param account who was signed in to DecorAIt when it was bought, if the store was told
 * @param finished the store knows it has been handed over
 * @param pending not paid yet: a parent has to agree, or it's being paid in cash
 */
class StorePurchase(val id: String, val productId: String, val receipt: String, val account: String?, val finished: Boolean, val pending: Boolean = false)

enum class BuyResult { BOUGHT, PENDING, CANCELLED, ALREADY_OWNED, FAILED }

/**
 * The App Store or Google Play: each app has its own. Every answer comes once,
 * on the main thread. Nothing here decides anything; [app.decorait.core.PurchaseModel] does.
 */
interface StoreFront {
    /** "apple" or "google", as the server calls it. */
    val name: String
    /** "the App Store", for sentences. */
    val title: String
    /** Tell [onPurchase] about everything bought from now on, here or on another device. */
    fun watch(onPurchase: (StorePurchase) -> Unit)
    /** Those of [ids] on sale to this person. None if the store can't be reached. */
    fun products(ids: List<String>, answer: (List<StoreProduct>) -> Unit)
    /** Show the store's own sheet. What's bought comes through [watch], before the answer. */
    fun buy(id: String, account: String, answer: (BuyResult) -> Unit)
    /** What isn't finished, and the plan if there is one. [restoring]: ask the store afresh. null if it can't be asked. */
    fun owned(restoring: Boolean, answer: (List<StorePurchase>?) -> Unit)
    /** It has been handed over. Until this is called the store keeps offering it, and Google refunds it after three days. */
    fun finish(purchase: StorePurchase, answer: (Boolean) -> Unit)
}

/** What the apps sell. Set up with these ids in both stores; the server decides what each is worth. */
object Sale {
    const val PLAN = "app.decorait.plan.monthly"
    /** Tokens in each pack: the web app's (TOKEN_PACKS in ../decorai/server.js). */
    private val packs = linkedMapOf("app.decorait.tokens.10" to 10, "app.decorait.tokens.20" to 20, "app.decorait.tokens.50" to 50)
    val ids = packs.keys + PLAN
    fun tokens(id: String): Int = packs[id] ?: 0
}
