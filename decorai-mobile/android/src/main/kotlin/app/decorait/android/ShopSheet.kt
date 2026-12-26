package app.decorait.android

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.decorait.core.PieceChange
import app.decorait.core.PieceMenu
import app.decorait.core.ShopModel
import app.decorait.core.ShopState
import app.decorait.core.design.Piece
import app.decorait.core.design.Shop
import app.decorait.core.design.ShopRow
import app.decorait.core.design.Tokens as T

private val TOUCH = 44.dp

/** A number on each piece in the picture, which fills the space with its edges cropped. Only right of the divider, where the picture is. */
@Composable
fun Markers(pieces: List<Piece>, pictureWidth: Int, pictureHeight: Int, divider: () -> Float, onPick: (Int) -> Unit) = BoxWithConstraints(Modifier.fillMaxSize().graphicsLayer {
    val from = divider()
    clip = true
    shape = GenericShape { size, _ -> addRect(Rect(size.width * from, 0f, size.width, size.height)) }
}) {
    val at = remember(pieces, maxWidth, maxHeight, pictureWidth, pictureHeight) {
        Shop.markers(pieces, maxWidth.value.toDouble(), maxHeight.value.toDouble(), pictureWidth.toDouble(), pictureHeight.toDouble(), TOUCH.value.toDouble())
    }
    at.forEach { m ->
        Box(
            Modifier.offset(m.x.dp - TOUCH / 2, m.y.dp - TOUCH / 2).size(TOUCH).clip(CircleShape).clickable(role = Role.Button) { onPick(m.number) }
                .semantics { contentDescription = "${m.piece.name}: shop or change it" },
            Alignment.Center,
        ) { Number(m.number, 28.dp) }
    }
}

@Composable
private fun Number(n: Int, size: Dp) {
    // Its circle doesn't grow with the phone's text size, so neither does it.
    val text = with(LocalDensity.current) { 14.dp.toSp() }
    Box(Modifier.size(size).clip(CircleShape).background(Color(T.accentPrimary)).border(2.dp, Color.White, CircleShape), Alignment.Center) {
        Text("$n", Modifier.clearAndSetSemantics { }, color = Color.White, fontSize = text, lineHeight = text)
    }
}

/** What's in the picture, or goes with its style, as searches in a few stores. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShopSheet(state: ShopState, shop: ShopModel) = Sheet(shop::close) {
    val list = state.list ?: return@Sheet
    Text("Shop this look", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
    Text(list.count, style = MaterialTheme.typography.titleMedium)
    Text(list.hint, color = Color(T.textSecondary))
    list.rows.forEachIndexed { i, row -> Row(row, if (list.fromPicture) i + 1 else null, row.id == state.pickedRow) }
    state.disclosure?.let { Text(it, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium) }
}

@Composable
private fun Row(row: ShopRow, number: Int?, picked: Boolean) {
    val links = LocalUriHandler.current
    val context = LocalContext.current
    val seen = remember { BringIntoViewRequester() }
    LaunchedEffect(picked) { if (picked) seen.bringIntoView() }
    Column(
        Modifier.fillMaxWidth().bringIntoViewRequester(seen).clip(MaterialTheme.shapes.medium)
            .background(if (picked) Color(T.accentPrimarySubtle) else Color.Transparent).padding(T.space2.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp), verticalAlignment = Alignment.CenterVertically) {
            number?.let { Number(it, 24.dp) }
            Text(row.label, style = MaterialTheme.typography.titleMedium)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space1.dp)) {
            row.links.forEach { link ->
                TextButton({
                    // The store's own app, if it's on the phone.
                    try { links.openUri(link.url) } catch (_: IllegalArgumentException) { Toast.makeText(context, "There’s no app on this phone for that.", Toast.LENGTH_LONG).show() }
                }, Modifier.semantics { contentDescription = link.label }) { Text(link.store) }
            }
        }
    }
}

/** One piece in the picture: shop for it, or change it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PieceSheet(menu: PieceMenu, shop: ShopModel, canChange: Boolean) = Sheet(shop::closePiece) {
    Text(menu.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
    if (menu.change == null) {
        Wide("Shop", onClick = shop::shopPiece)
        Wide("Swap…", canChange, primary = false) { shop.startChange(PieceChange.SWAP) }
        Wide("Remove", canChange, primary = false, onClick = shop::remove)
        Wide("Change the rest…", canChange, primary = false) { shop.startChange(PieceChange.KEEP) }
        return@Sheet
    }
    Text(menu.prompt, style = MaterialTheme.typography.titleMedium)
    if (menu.ideas.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space2.dp), verticalArrangement = Arrangement.spacedBy(T.space2.dp)) {
        menu.ideas.forEach { idea -> SuggestionChip({ shop.swapFor(idea) }, { Text(Shop.titled(idea)) }, Modifier.defaultMinSize(minHeight = 48.dp), enabled = canChange) }
    }
    WordsBox(
        menu.words, { shop.state.value.menu?.words.orEmpty() }, shop::setWords, menu.prompt, menu.hint, lines = 1,
        keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.None, imeAction = ImeAction.Done), onDone = { if (canChange) shop.apply() },
    )
    Wide("Apply", canChange && menu.canApply, onClick = shop::apply)
    TextButton({ shop.startChange(null) }) { Text("Back") }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun Sheet(onClose: () -> Unit, content: @Composable () -> Unit) =
    ModalBottomSheet(onClose, containerColor = Color(T.bgPrimary), sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = T.space4.dp).padding(bottom = T.space6.dp), Arrangement.spacedBy(T.space3.dp)) { content() }
    }
