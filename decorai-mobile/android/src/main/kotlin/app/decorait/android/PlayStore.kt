package app.decorait.android

import android.app.Activity
import android.content.Context
import app.decorait.core.sell.BuyResult
import app.decorait.core.sell.Sale
import app.decorait.core.sell.StoreFront
import app.decorait.core.sell.StoreProduct
import app.decorait.core.sell.StorePurchase
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.ConsumeParams
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import java.lang.ref.WeakReference
import java.math.BigDecimal
import java.math.RoundingMode
import java.text.NumberFormat
import java.util.Currency

/** A store whose sheet needs a screen to open over. */
interface OverScreen { var screen: WeakReference<Activity> }

/** Google Play. Its answers come on another thread; they're passed on from the main one. */
class PlayStore(private val context: Context) : StoreFront, OverScreen {
    override val name = "google"
    override val title = "Google Play"
    override var screen = WeakReference<Activity>(null)
    private var onPurchase: (StorePurchase) -> Unit = {}
    private var onBought: ((BuyResult) -> Unit)? = null
    private var details = emptyMap<String, ProductDetails>()
    /** Asked before Play had answered the first time. */
    private val waiting = mutableListOf<(Boolean) -> Unit>()
    private var connecting = false

    private val client = BillingClient.newBuilder(context)
        .setListener { result, purchases -> main { bought(result, purchases.orEmpty()) } }
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        .enableAutoServiceReconnection()
        .build()

    private fun main(run: () -> Unit) { context.mainExecutor.execute(run) }

    private fun connected(then: (Boolean) -> Unit) {
        if (client.isReady) return then(true)
        waiting += then
        if (connecting) return
        connecting = true
        fun over(ready: Boolean) = main { connecting = false; waiting.toList().also { waiting.clear() }.forEach { it(ready) } }
        client.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) = over(result.responseCode == BillingResponseCode.OK)
            override fun onBillingServiceDisconnected() = over(false)
        })
    }

    override fun watch(onPurchase: (StorePurchase) -> Unit) { this.onPurchase = onPurchase }

    override fun products(ids: List<String>, answer: (List<StoreProduct>) -> Unit) = connected { ready ->
        if (!ready) return@connected answer(emptyList())
        // Play takes one kind at a time.
        val (packs, plans) = ids.partition { Sale.tokens(it) > 0 }
        find(packs, ProductType.INAPP) { one -> find(plans, ProductType.SUBS) { two ->
            details = (one + two).associateBy { it.productId }
            answer((one + two).mapNotNull(::product))
        } }
    }

    private fun find(ids: List<String>, type: String, answer: (List<ProductDetails>) -> Unit) {
        val wanted = ids.map { QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(type).build() }
        client.queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(wanted).build()) { result, found ->
            main { answer(if (result.responseCode == BillingResponseCode.OK) found.productDetailsList else emptyList()) }
        }
    }

    private fun product(d: ProductDetails): StoreProduct? {
        pack(d)?.let { offer ->
            val money = NumberFormat.getCurrencyInstance().apply { currency = Currency.getInstance(offer.priceCurrencyCode) }
            val each = BigDecimal.valueOf(offer.priceAmountMicros, 6).divide(BigDecimal(Sale.tokens(d.productId)), money.maximumFractionDigits, RoundingMode.DOWN)
            return StoreProduct(d.productId, offer.formattedPrice, money.format(each))
        }
        return monthly(d)?.let { StoreProduct(d.productId, it.pricingPhases.pricingPhaseList.last().formattedPrice) }
    }

    /** The usual price, without a special offer: the sheet doesn't explain any. */
    private fun pack(d: ProductDetails) = d.oneTimePurchaseOfferDetailsList?.let { all -> all.find { it.offerId == null } ?: all.firstOrNull() }
    private fun monthly(d: ProductDetails) = d.subscriptionOfferDetails?.find { it.offerId == null }

    override fun buy(id: String, account: String, answer: (BuyResult) -> Unit) {
        val screen = screen.get() ?: return answer(BuyResult.FAILED)
        val d = details[id] ?: return answer(BuyResult.FAILED)
        val offer = pack(d)?.offerToken ?: monthly(d)?.offerToken
        val item = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(d).apply { offer?.let(::setOfferToken) }.build()
        onBought = answer
        val result = client.launchBillingFlow(screen, BillingFlowParams.newBuilder().setProductDetailsParamsList(listOf(item)).setObfuscatedAccountId(account).build())
        // Otherwise the listener says how it went.
        if (result.responseCode != BillingResponseCode.OK) bought(result, emptyList())
    }

    private fun bought(result: BillingResult, purchases: List<Purchase>) {
        val ok = result.responseCode == BillingResponseCode.OK
        val all = if (ok) purchases.map(::purchase) else emptyList()
        all.forEach(onPurchase)
        val answer = onBought ?: return
        onBought = null
        answer(when {
            ok -> if (all.isNotEmpty() && all.all { it.pending }) BuyResult.PENDING else BuyResult.BOUGHT
            result.responseCode == BillingResponseCode.USER_CANCELED -> BuyResult.CANCELLED
            result.responseCode == BillingResponseCode.ITEM_ALREADY_OWNED -> BuyResult.ALREADY_OWNED
            else -> BuyResult.FAILED
        })
    }

    private fun purchase(p: Purchase) = StorePurchase(
        p.purchaseToken, p.productsList.first().productId, p.purchaseToken, p.accountIdentifiers?.obfuscatedAccountId,
        finished = p.isAcknowledged, pending = p.purchaseState != Purchase.PurchaseState.PURCHASED,
    )

    /** Play keeps itself up to date, so restoring asks nothing more. */
    override fun owned(restoring: Boolean, answer: (List<StorePurchase>?) -> Unit) = connected { ready ->
        if (!ready) return@connected answer(null)
        held(ProductType.INAPP) { packs -> held(ProductType.SUBS) { plans ->
            answer(if (packs == null || plans == null) null else (packs + plans).map(::purchase))
        } }
    }

    private fun held(type: String, answer: (List<Purchase>?) -> Unit) = client.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(type).build()) { result, found ->
        main { answer(found.takeIf { result.responseCode == BillingResponseCode.OK }) }
    }

    override fun finish(purchase: StorePurchase, answer: (Boolean) -> Unit) = connected { ready ->
        // The server may have done it already.
        fun over(result: BillingResult) = main { answer(result.responseCode == BillingResponseCode.OK || result.responseCode == BillingResponseCode.ITEM_NOT_OWNED) }
        when {
            !ready -> answer(false)
            // Used up, so the same pack can be bought again.
            Sale.tokens(purchase.productId) > 0 -> client.consumeAsync(ConsumeParams.newBuilder().setPurchaseToken(purchase.receipt).build()) { result, _ -> over(result) }
            else -> client.acknowledgePurchase(AcknowledgePurchaseParams.newBuilder().setPurchaseToken(purchase.receipt).build(), ::over)
        }
    }
}
