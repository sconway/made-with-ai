package app.decorait.android

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.decorait.core.PurchaseModel
import app.decorait.core.PurchaseState
import app.decorait.core.design.Tokens as T
import app.decorait.core.sell.GateWords
import app.decorait.core.sell.Sale

/** Offers premium designs, then does what was asked for. null where nothing is on sale. */
val LocalBuyPremium = staticCompositionLocalOf<((then: () -> Unit) -> Unit)?> { null }

/** Every way to pay, and why it's being shown. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PurchaseSheet(state: PurchaseState, purchases: PurchaseModel, onOpen: (String) -> Unit) = ModalBottomSheet(
    purchases::close, containerColor = Color(T.bgPrimary),
    sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded)),
) {
    val words = state.words ?: return@ModalBottomSheet
    Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = T.space4.dp).padding(bottom = T.space6.dp), Arrangement.spacedBy(T.space3.dp)) {
        val done = state.done
        if (done != null) {
            Text("Thank you", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
            Text(done, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            state.balance?.let { Quiet("You have $it.") }
            Wide("Done", onClick = purchases::close)
            return@Column
        }
        Text(words.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
        words.blocked?.let { Text(it) }
        Quiet(words.cost)
        words.next?.let { Quiet(it) }
        state.balance?.let { Text("You have $it.", style = MaterialTheme.typography.titleSmall) }
        if (state.busy != null) Row(Modifier.semantics { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            Text(state.busyWords)
        }
        Problem(state.error)
        if (state.canRetry) Wide("Try again", state.busy == null, onClick = purchases::retry)
        state.notice?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        val tokens = @Composable { if (words.showTokens && state.packs.isNotEmpty()) Packs(state, words, purchases) }
        val plan = @Composable { if (words.showPlan && !state.subscribed && state.planPrice != null) Plan(state, words, purchases) }
        when {
            state.loading && state.packs.isEmpty() && state.planPrice == null -> Quiet("Getting today’s prices…")
            state.nothingOnSale -> Quiet("Nothing can be bought right now. Check your connection and that you’re signed in to Google Play, then open this again.")
            words.tokensFirst -> { tokens(); plan() }
            else -> { plan(); tokens() }
        }
        if (state.subscribed) {
            if (state.planIsHere) Wide("Change or cancel your plan", primary = false) { onOpen("https://play.google.com/store/account/subscriptions?sku=${Sale.PLAN}&package=app.decorait") }
            else if (!state.loading) Quiet("Your monthly plan wasn’t bought with this Google Play account. Change or cancel it where you bought it.")
        }
        FlowRow {
            TextButton(purchases::restore, enabled = state.busy == null) { Text("Restore purchases") }
            TextButton({ onOpen(state.termsUrl) }) { Text("Terms") }
            TextButton({ onOpen(state.privacyUrl) }) { Text("Privacy Policy") }
        }
    }
}

@Composable
private fun Quiet(text: String) = Text(text, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)

@Composable
private fun Option(title: String, best: Boolean, content: @Composable () -> Unit) = Surface(
    Modifier.fillMaxWidth(), MaterialTheme.shapes.medium, Color(T.bgSecondary),
    border = BorderStroke(if (best) 2.dp else 1.dp, Color(if (best) T.accentPrimary else T.borderPrimary)),
) {
    Column(Modifier.padding(T.space4.dp), Arrangement.spacedBy(T.space2.dp)) {
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
            Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
            if (best) Text("Best for this", color = Color(T.accentPrimary), style = MaterialTheme.typography.labelLarge)
        }
        content()
    }
}

@Composable
private fun Packs(state: PurchaseState, words: GateWords, purchases: PurchaseModel) = Option("Token packs", words.recommends && words.tokensFirst) {
    Quiet("One token is one premium design. Pay once; there’s no subscription.")
    state.packs.forEach { pack ->
        Surface({ purchases.buy(pack.id) }, Modifier.fillMaxWidth(), state.busy == null, MaterialTheme.shapes.medium, Color(T.bgPrimary), border = BorderStroke(1.dp, Color(T.borderStrong))) {
            Row(Modifier.heightIn(min = 48.dp).padding(horizontal = T.space3.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                Text(pack.name, style = MaterialTheme.typography.titleSmall)
                Text(pack.price)
            }
        }
    }
}

@Composable
private fun Plan(state: PurchaseState, words: GateWords, purchases: PurchaseModel) = Option("Monthly plan", words.recommends && !words.tokensFirst) {
    Text("${state.planPrice} / month", style = MaterialTheme.typography.titleLarge)
    words.planPoints.forEach { Text("•  $it", style = MaterialTheme.typography.bodyMedium) }
    Wide("Subscribe", state.busy == null) { purchases.buy(Sale.PLAN) }
    Quiet(state.planTerms)
}
