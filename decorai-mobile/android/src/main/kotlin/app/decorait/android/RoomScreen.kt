package app.decorait.android

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.graphics.toColorInt
import app.decorait.core.RoomModel
import app.decorait.core.RoomState
import app.decorait.core.design.Tokens as T
import app.decorait.core.plan.PlanCatalog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** "Render a room": which room, where the camera stands, a style, and the pictures. */
@Composable
fun RoomScreen(state: RoomState, rooms: RoomModel) = Column(Modifier.fillMaxSize().background(Color(T.bgPrimary))) {
    BackHandler { rooms.close() }
    Row(Modifier.padding(end = T.space4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(rooms::close, Modifier.size(48.dp).semantics { contentDescription = "Back to the plan" }) { Text("←", style = MaterialTheme.typography.titleLarge) }
        Text("Render a room", Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    }
    BoxWithConstraints(Modifier.weight(1f)) {
        if (maxWidth >= WIDE) Row(Modifier.fillMaxSize()) {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(T.space4.dp), Arrangement.spacedBy(T.space3.dp)) { Stage(state, rooms) }
            Column(Modifier.widthIn(max = 360.dp).verticalScroll(rememberScrollState()).padding(T.space4.dp), Arrangement.spacedBy(T.space3.dp)) { Choices(state, rooms) }
        } else Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = T.space4.dp).padding(bottom = T.space4.dp), Arrangement.spacedBy(T.space3.dp)) {
            Stage(state, rooms)
            Choices(state, rooms)
        }
    }
    Column(Modifier.fillMaxWidth().background(Color(T.bgSecondary)).padding(horizontal = T.space4.dp, vertical = T.space2.dp), Arrangement.spacedBy(T.space1.dp)) {
        Text("Each render uses one premium generation and takes about a minute.", color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
        Wide(state.button, state.canRender, onClick = rooms::render)
    }
}

@Composable
private fun Stage(state: RoomState, rooms: RoomModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val picture by rememberPicture(state.picture, 1600)
    Box(Modifier.fillMaxWidth().aspectRatio(1.5f).clip(MaterialTheme.shapes.medium).background(Color(T.bgTertiary)), Alignment.Center) {
        val shown = picture
        if (state.picture != null && shown != null) Image(shown, "${state.caption}. ${state.roomName}", Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
        else if (state.views.isEmpty()) Text("This room is too small to place a camera in.", Modifier.padding(T.space4.dp)) else CircularProgressIndicator()
        if (state.rendering) Row(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(T.surfaceOverlay)).padding(T.space3.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
            Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically,
        ) { CircularProgressIndicator(Modifier.size(20.dp), color = Color.White, strokeWidth = 2.dp); Text(state.progress, color = Color.White) }
    }
    Text(state.caption, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
    Problem(state.error)
    if (state.renders.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(T.space2.dp), Alignment.CenterVertically) {
        FilterChip(state.shown == null, rooms::showGuide, { Text("3D guide") })
        state.renders.forEachIndexed { i, r ->
            val on = state.shown == r
            Picture(
                r.picture, "Render ${i + 1}: ${r.caption}",
                Modifier.height(56.dp).aspectRatio(1.5f).clip(MaterialTheme.shapes.small).border(if (on) 3.dp else 1.dp, if (on) MaterialTheme.colorScheme.primary else Color(T.borderSubtle), MaterialTheme.shapes.small)
                    .selectable(on, role = Role.RadioButton) { rooms.show(r) }, 240,
            )
        }
    }
    state.shown?.let { r ->
        Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
            TextButton({ sendFile(context, r.picture, "image/jpeg") }) { Text("Share") }
            TextButton({
                scope.launch {
                    val saved = withContext(Dispatchers.IO) { savePicture(context, File(r.picture)) }
                    Toast.makeText(context, if (saved) "Saved to your photos." else "The picture wasn’t saved. Try again in a moment.", Toast.LENGTH_LONG).show()
                }
            }) { Text("Save to this phone") }
        }
    }
}

@Composable
private fun Choices(state: RoomState, rooms: RoomModel) {
    @Composable fun title(text: String) = Text(text, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    title("Room")
    state.map?.let { map ->
        PlanPreview(map, null, Modifier.fillMaxWidth().height(200.dp).pointerInput(map) {
            detectTapGestures { p -> val (by, left, top) = map.fit(size.width.toFloat(), size.height.toFloat()); rooms.tapMap(((p.x - left) / by).toDouble(), ((p.y - top) / by).toDouble()) }
        })
    }
    Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(T.space2.dp)) {
        state.rooms.forEach { FilterChip(it.id == state.roomId, { rooms.pick(it.id) }, { Text(it.name) }) }
    }
    Text(state.facts, color = Color(T.textSecondary))
    title("Camera")
    if (state.views.isEmpty()) Text("This room is too small to place a camera in.")
    state.views.forEach { RoomChoice(it.name, null, emptyList(), it.id == state.viewId, !state.rendering) { rooms.stand(it.id) } }
    title("Style")
    PlanCatalog.roomStyles.forEach { RoomChoice(it.name, it.about, it.swatches, it.id == state.styleId, !state.rendering) { rooms.style(it.id) } }
}

@Composable
private fun RoomChoice(name: String, about: String?, swatches: List<String>, on: Boolean, enabled: Boolean, onPick: () -> Unit) = Row(
    Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(MaterialTheme.shapes.medium).border(if (on) 2.dp else 1.dp, if (on) MaterialTheme.colorScheme.primary else Color(T.borderSubtle), MaterialTheme.shapes.medium)
        .selectable(on, enabled, Role.RadioButton, onClick = onPick).padding(horizontal = T.space3.dp, vertical = T.space2.dp),
    Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically,
) {
    if (swatches.isNotEmpty()) Row { swatches.forEach { Box(Modifier.size(14.dp, 28.dp).background(Color(it.toColorInt()))) } }
    Column(Modifier.weight(1f)) {
        Text(name, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal)
        about?.let { Text(it, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium) }
    }
}
