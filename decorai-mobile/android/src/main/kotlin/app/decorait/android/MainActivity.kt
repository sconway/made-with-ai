package app.decorait.android

import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.decorait.core.AccountModel
import app.decorait.core.sell.Gate

private enum class Tab(val label: String, val icon: Int) {
    Design("Design", R.drawable.ic_home),
    Plans("Plans", R.drawable.ic_plan),
    Build("Build", R.drawable.ic_build),
    Library("Library", R.drawable.ic_library),
    Account("Account", R.drawable.ic_person),
}

class MainActivity : ComponentActivity() {
    private val core get() = (application as DecoraitApplication).core
    private val account: AccountModel get() = core.account

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Not after a rotation: the link was dealt with the first time.
        if (savedInstanceState == null) openLink(intent)
        setContent {
            DecoraitTheme {
                val state by account.state.collectAsStateWithLifecycle()
                val room by core.redesign.state.collectAsStateWithLifecycle()
                var tab by rememberSaveable { mutableStateOf(Tab.Design) }
                val area by core.area.state.collectAsStateWithLifecycle()
                val arrange by core.arrange.state.collectAsStateWithLifecycle()
                val shop by core.shop.state.collectAsStateWithLifecycle()
                val feng by core.fengShui.state.collectAsStateWithLifecycle()
                val library by core.library.state.collectAsStateWithLifecycle()
                val plans by core.plans.state.collectAsStateWithLifecycle()
                val importing by core.plans.importer.state.collectAsStateWithLifecycle()
                val builds by core.builds.state.collectAsStateWithLifecycle()
                val render by core.rooms.state.collectAsStateWithLifecycle()
                val sale by core.purchases.state.collectAsStateWithLifecycle()
                val share by core.share.state.collectAsStateWithLifecycle()
                // Sent to sign in from another screen: back to it once that's done.
                var returnTo by rememberSaveable { mutableStateOf<Tab?>(null) }
                fun signIn() { core.share.close(); core.fengShui.close(); returnTo = tab; tab = Tab.Account }
                LaunchedEffect(state.signedIn) { if (state.signedIn) returnTo?.let { returnTo = null; tab = it } }
                LaunchedEffect(library.opened) { if (library.opened) { core.library.shown(); tab = Tab.Design } }
                LaunchedEffect(state.openInBrowser) {
                    state.openInBrowser?.let { account.browserOpened(); openBrowser(it) }
                }
                val buyPremium: ((() -> Unit) -> Unit)? = if (sale.sells) { then -> core.purchases.outOfPremium(then) } else null
                CompositionLocalProvider(LocalBuyPremium provides buyPremium) {
                Scaffold(
                    bottomBar = {
                        // Drawing and building take the whole screen.
                        if (!(tab == Tab.Plans && (plans.editing || importing.open) || tab == Tab.Build && builds.editing)) NavigationBar {
                            Tab.entries.forEach {
                                NavigationBarItem(
                                    selected = tab == it,
                                    onClick = { tab = it; returnTo = null; if (it == Tab.Account) account.refresh() },
                                    icon = { Icon(painterResource(it.icon), contentDescription = null) },
                                    label = { Text(it.label) },
                                    colors = NavigationBarItemDefaults.colors(selectedTextColor = MaterialTheme.colorScheme.primary),
                                )
                            }
                        }
                    },
                    containerColor = MaterialTheme.colorScheme.background,
                ) { inset ->
                    Box(Modifier.padding(inset).consumeWindowInsets(inset).fillMaxSize()) {
                        when (tab) {
                            Tab.Design -> DesignScreen(room, core.redesign, core.share, area, core.area, arrange, core.arrange, shop, core.shop, feng, core.fengShui, state.premiumLeft, ::signIn)
                            Tab.Plans -> if (plans.editing && render.open) RoomScreen(render, core.rooms) else PlanScreen(plans, core.plans, core.rooms, ::signIn)
                            Tab.Build -> WoodScreen(builds, core.builds, ::signIn)
                            Tab.Library -> LibraryScreen(library, core.library, room, onSignIn = ::signIn, onNew = { tab = Tab.Design }, onKeepMore = { core.purchases.open(Gate.LIBRARY); Unit }.takeIf { sale.sells && !sale.subscribed })
                            Tab.Account -> AccountScreen(state, account, { core.purchases.open(Gate.PLANS); Unit }.takeIf { sale.sells }, ::openPage)
                        }
                    }
                }
                if (share.open) ShareSheet(share, core.share, ::signIn)
                if (tab == Tab.Design && feng.open) FengShuiSheet(feng, core.fengShui, room, core.redesign, state.premiumLeft, ::signIn)
                if (tab == Tab.Design && shop.open) ShopSheet(shop, core.shop)
                if (tab == Tab.Design) shop.menu?.let { PieceSheet(it, core.shop, !room.busy) }
                if (sale.open) PurchaseSheet(sale, core.purchases, ::openPage)
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        (application as DecoraitApplication).showsStoreOver(this)
        core.purchases.catchUp()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openLink(intent)
    }

    private fun openLink(intent: Intent) {
        if (intent.action == Intent.ACTION_VIEW) intent.dataString?.let(account::opened)
    }

    private fun openPage(url: String) = try {
        startActivity(Intent(Intent.ACTION_VIEW, url.toUri()))
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(this, "That page needs a web browser.", Toast.LENGTH_LONG).show()
    }

    private fun openBrowser(url: String) = try {
        CustomTabsIntent.Builder().build().launchUrl(this, url.toUri())
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(this, "Signing in this way needs a web browser.", Toast.LENGTH_LONG).show()
    }
}
