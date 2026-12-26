package app.decorait.android

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.os.Build
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import app.decorait.core.ShareModel
import app.decorait.core.ShareState
import app.decorait.core.design.Tokens as T
import java.io.File
import kotlinx.coroutines.launch

/** Shows exactly what leaves the phone, before anything does. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShareSheet(state: ShareState, share: ShareModel, onSignIn: () -> Unit) = ModalBottomSheet(share::close, containerColor = Color(T.bgPrimary), sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(horizontal = T.space4.dp).padding(bottom = T.space6.dp),
        Arrangement.spacedBy(T.space3.dp),
    ) {
        Text("Share this design", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
        val card by rememberPicture(state.card, 1440)
        Box(Modifier.fillMaxWidth().height(300.dp).clip(MaterialTheme.shapes.medium).background(Color(T.bgTertiary)), Alignment.Center) {
            card?.let { Image(it, "Your room before and after, as it will be shared", contentScale = ContentScale.Fit) }
                ?: if (state.error == null) CircularProgressIndicator() else Unit
        }
        Wide("Share picture", state.card != null) {
            val file = FileProvider.getUriForFile(context, "${context.packageName}.files", File(state.card!!))
            val send = Intent(Intent.ACTION_SEND).setType("image/jpeg").putExtra(Intent.EXTRA_STREAM, file).putExtra(Intent.EXTRA_TEXT, state.message).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            send.clipData = ClipData.newRawUri(null, file) // for the preview, and the permission
            try { context.startActivity(Intent.createChooser(send, null)) } catch (_: ActivityNotFoundException) {
                Toast.makeText(context, "There’s no app on this phone for that.", Toast.LENGTH_LONG).show()
            }
        }
        Problem(state.error)
        state.notice?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        if (!state.offersLinks) return@Column
        val link = state.link
        when {
            !state.signedIn -> Wide("Sign in to create a link", primary = false, onClick = onSignIn)
            link == null -> {
                Wide(if (state.busy) "One moment…" else "Create a link", !state.busy && state.card != null, primary = false, onClick = share::createLink)
                Text("Anyone with the link can see this before-and-after picture. You can take it down at any time.", color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
            }
            else -> {
                Text("Your link", style = MaterialTheme.typography.titleMedium)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    SelectionContainer(Modifier.weight(1f)) { Text(link) }
                    TextButton({
                        scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("DecorAIt link", link))) }
                        // From 13 on, Android says so itself.
                        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) Toast.makeText(context, "Copied", Toast.LENGTH_SHORT).show()
                    }) { Text("Copy") }
                }
                Text("Anyone with this link can see the picture.", color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
            }
        }
        if (state.links.isEmpty()) return@Column
        Text(state.linksTitle, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        state.links.forEach { l ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(l.address, style = MaterialTheme.typography.bodyMedium)
                    Text(l.line, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
                }
                TextButton({ share.stop(l.id) }, Modifier.semantics { contentDescription = "Stop sharing ${l.address}" }, enabled = !state.busy) { Text("Stop sharing") }
            }
        }
    }
}
