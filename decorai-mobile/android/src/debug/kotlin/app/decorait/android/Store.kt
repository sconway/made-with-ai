package app.decorait.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import app.decorait.core.sell.BuyResult
import app.decorait.core.sell.Sale
import app.decorait.core.sell.StoreFront
import app.decorait.core.sell.StoreProduct
import app.decorait.core.sell.StorePurchase
import java.lang.ref.WeakReference

/** Google Play only sells what's set up in its console. `-Pdecorait.practiceStore=true` tries the screens without it. */
fun storeFor(context: Context): StoreFront = if (BuildConfig.PRACTICE_STORE) PracticeStore() else PlayStore(context)

/** Sells nothing for no money, and forgets it when the app closes. Its receipts mean nothing to a real server. */
class PracticeStore : StoreFront, OverScreen {
    override val name = "google"
    override val title = "the practice store"
    override var screen = WeakReference<Activity>(null)
    private var onPurchase: (StorePurchase) -> Unit = {}
    private val held = mutableListOf<StorePurchase>()
    private var count = 0

    override fun watch(onPurchase: (StorePurchase) -> Unit) { this.onPurchase = onPurchase }

    override fun products(ids: List<String>, answer: (List<StoreProduct>) -> Unit) = answer(ids.map {
        when (Sale.tokens(it)) { 10 -> StoreProduct(it, "$4.99", "$0.49"); 20 -> StoreProduct(it, "$9.99", "$0.49"); 50 -> StoreProduct(it, "$19.99", "$0.39"); else -> StoreProduct(it, "$19.99") }
    })

    override fun buy(id: String, account: String, answer: (BuyResult) -> Unit) {
        val screen = screen.get() ?: return answer(BuyResult.FAILED)
        AlertDialog.Builder(screen).setTitle("Practice store").setMessage("Pretend to buy $id?").setCancelable(false)
            .setPositiveButton("Buy") { _, _ ->
                val bought = "practice-${count++}:$id".let { StorePurchase(it, id, it, account, finished = false) }
                held += bought
                onPurchase(bought)
                answer(BuyResult.BOUGHT)
            }
            .setNegativeButton("Cancel") { _, _ -> answer(BuyResult.CANCELLED) }.show()
    }

    override fun owned(restoring: Boolean, answer: (List<StorePurchase>?) -> Unit) = answer(held.toList())

    override fun finish(purchase: StorePurchase, answer: (Boolean) -> Unit) {
        held.removeAll { it.id == purchase.id }
        if (purchase.productId == Sale.PLAN) held += purchase.run { StorePurchase(id, productId, receipt, account, finished = true) }
        answer(true)
    }
}
