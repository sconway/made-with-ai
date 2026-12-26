package app.decorait.android

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.graphics.withSave
import app.decorait.core.ImportCheck
import app.decorait.core.ImportModel
import app.decorait.core.ImportState
import app.decorait.core.PartQuestion
import app.decorait.core.RoomQuestion
import app.decorait.core.design.Tokens as T
import app.decorait.core.image.PlanPen
import app.decorait.core.plan.read.PartKind

/** "Check what we found": a DXF or PDF file's drawing, colored by what each part of it was read as. */
@Composable
fun ImportScreen(state: ImportState, importer: ImportModel) {
    var sizing by remember { mutableStateOf(false) }
    BackHandler { if (state.part != null || state.room != null) importer.letGo() else importer.cancel() }
    BoxWithConstraints(Modifier.fillMaxSize().background(Color(T.bgPrimary)).imePadding()) {
        val wide = maxWidth >= WIDE
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.fillMaxWidth().padding(start = T.space4.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Check what we found", Modifier.semantics { heading() }, maxLines = 1, style = MaterialTheme.typography.titleMedium)
                    Text(state.file, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, color = Color(T.textSecondary), style = MaterialTheme.typography.bodySmall)
                }
                state.size?.let { TextButton({ sizing = true }, Modifier.semantics { contentDescription = "Plan size: $it. Change it" }) { Text(it, color = if (state.sizeGuessed) Color(T.statusWarning) else MaterialTheme.colorScheme.primary) } }
                IconButton(importer::cancel, Modifier.size(48.dp).semantics { contentDescription = "Cancel import" }) { Text("✕", style = MaterialTheme.typography.titleMedium) }
            }
            Status(state, importer) { sizing = true }
            Row(Modifier.weight(1f)) {
                Column(Modifier.weight(1f).fillMaxHeight()) {
                    Drawing(state, importer, Modifier.weight(1f).fillMaxWidth())
                    if (!wide) Column(Modifier.fillMaxWidth().background(Color(T.bgSecondary))) { Panel(state, importer, Modifier.heightIn(max = 320.dp)) }
                }
                if (wide) Column(Modifier.width(340.dp).fillMaxHeight().background(Color(T.bgSecondary))) { Panel(state, importer, Modifier.weight(1f)) }
            }
        }
        if (state.busy) Busy("Making the floor plan…", Modifier.align(Alignment.Center))
    }
    if (sizing) SizeOf(state, importer) { sizing = false }
}

@Composable
private fun Status(state: ImportState, importer: ImportModel, onSize: () -> Unit) = Column(Modifier.padding(horizontal = T.space4.dp).padding(bottom = T.space2.dp), Arrangement.spacedBy(T.space1.dp)) {
    Row(Modifier.semantics { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(T.space2.dp), Alignment.CenterVertically) {
        if (state.check == ImportCheck.BUSY) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
        Text(state.status, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = Color(if (state.check == ImportCheck.UNAVAILABLE) T.statusWarning else T.textPrimary))
        if (state.unsure) OutlinedButton(importer::walk) { Text("Show me") }
    }
    state.sizeWarning?.let {
        Row(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.small).background(Color(T.statusWarningBg)).padding(start = T.space3.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(it, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
            TextButton(onSize) { Text("Set the size") }
        }
    }
}

@Composable
private fun Drawing(state: ImportState, importer: ImportModel, modifier: Modifier) {
    val density = LocalDensity.current
    val pen = remember { PlanPen() }
    Box(modifier.clipToBounds().background(Color.White).onSizeChanged { with(density) { importer.size(it.width.toDp().value.toDouble(), it.height.toDp().value.toDouble()) } }) {
        Canvas(Modifier.fillMaxSize().semantics { contentDescription = state.described }.fingers(importer::press, importer::moveTo, importer::lift, importer::takeBack, importer::pinch)) {
            val by = density.density * state.zoom.toFloat()
            drawIntoCanvas { c ->
                c.nativeCanvas.withSave {
                    translate(state.panX.toFloat() * density.density, state.panY.toFloat() * density.density)
                    scale(by, by)
                    pen.draw(this, state.shapes, state.zoom) { null }
                    pen.draw(this, state.over, state.zoom) { null }
                }
            }
        }
        Row(Modifier.align(Alignment.BottomEnd).padding(T.space2.dp).clip(MaterialTheme.shapes.medium).background(Color.White.copy(alpha = 0.92f)).border(1.dp, Color(T.borderSubtle), MaterialTheme.shapes.medium), verticalAlignment = Alignment.CenterVertically) {
            IconButton(importer::zoomOut, Modifier.size(48.dp).semantics { contentDescription = "Zoom out" }) { Text("−", style = MaterialTheme.typography.titleLarge) }
            IconButton(importer::zoomIn, Modifier.size(48.dp).semantics { contentDescription = "Zoom in" }) { Text("+", style = MaterialTheme.typography.titleLarge) }
            TextButton(importer::fit) { Text("Fit") }
        }
    }
}

/** What was found, or about what's been touched. */
@Composable
private fun Panel(state: ImportState, importer: ImportModel, modifier: Modifier) {
    val part = state.part
    val room = state.room
    Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = T.space4.dp, vertical = T.space2.dp), Arrangement.spacedBy(T.space2.dp)) {
        when {
            part != null -> Part(part, importer)
            room != null -> Room(room, importer)
            else -> {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
                    state.found.forEach { f ->
                        FilterChip(f.shown && f.drawn, { importer.show(f.kind, !f.shown) }, { Text(f.label) }, Modifier.semantics { contentDescription = if (!f.drawn) f.label else if (f.shown) "${f.label}, shown" else "${f.label}, hidden" }, enabled = f.drawn, leadingIcon = { Dot(f.kind, f.shown) })
                    }
                }
                Text("Tap anything on the plan to change what it is. Tap a room name to rename it.", color = Color(T.textSecondary), style = MaterialTheme.typography.bodySmall)
            }
        }
    }
    if (part == null && room == null) Row(Modifier.fillMaxWidth().padding(start = T.space4.dp, end = T.space4.dp, bottom = T.space3.dp), Arrangement.spacedBy(T.space2.dp)) {
        OutlinedButton(importer::cancel, Modifier.heightIn(min = 48.dp), shape = MaterialTheme.shapes.medium) { Text("Cancel") }
        Button(importer::finish, Modifier.weight(1f).heightIn(min = 48.dp), enabled = !state.busy, shape = MaterialTheme.shapes.medium) { Text("Import layout") }
    }
}

@Composable
private fun Dot(kind: PartKind, filled: Boolean = true) = Box(Modifier.size(12.dp).clip(RoundedCornerShape(3.dp)).then(if (filled) Modifier.background(Color(kind.color)) else Modifier.border(1.dp, Color(kind.color), RoundedCornerShape(3.dp))))

@Composable
private fun Title(text: String, onDone: () -> Unit) = Row(verticalAlignment = Alignment.CenterVertically) {
    Text(text, Modifier.weight(1f).semantics { heading(); liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.titleMedium)
    TextButton(onDone) { Text("Done") }
}

@Composable
private fun Part(part: PartQuestion, importer: ImportModel) {
    Title(part.title, importer::letGo)
    part.about?.let { Text(it, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
        importer.kinds.forEach { kind -> FilterChip(part.kind == kind, { importer.choose(kind) }, { Text(importer.name(kind)) }, leadingIcon = { Dot(kind) }) }
    }
    part.piece?.let { piece ->
        var open by remember { mutableStateOf(false) }
        Box {
            OutlinedButton({ open = true }, Modifier.fillMaxWidth().heightIn(min = 48.dp).semantics { contentDescription = "Furniture type: ${piece.name}" }, shape = MaterialTheme.shapes.medium) { Text(piece.name, Modifier.weight(1f)); Text("▾") }
            DropdownMenu(open, { open = false }, Modifier.heightIn(max = 420.dp)) {
                part.pieces.forEach { room ->
                    room.name?.let { Text(it, Modifier.padding(horizontal = T.space3.dp, vertical = T.space2.dp).semantics { heading() }, color = Color(T.textSecondary), style = MaterialTheme.typography.labelLarge) }
                    room.pieces.forEach { p -> DropdownMenuItem({ Text(p.name) }, { open = false; importer.choosePiece(p.id) }) }
                }
            }
        }
    }
    part.becomes?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium) }
    part.alike?.let {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(part.changesAlike, role = Role.Checkbox, onValueChange = importer::changeAlike), Arrangement.spacedBy(T.space2.dp), Alignment.CenterVertically) { Checkbox(part.changesAlike, null); Text(it) }
    }
    part.step?.let { step -> Row(verticalAlignment = Alignment.CenterVertically) { Text(step, Modifier.weight(1f), color = Color(T.textSecondary)); TextButton(importer::next) { Text(part.next.orEmpty()) } } }
}

@Composable
private fun Room(room: RoomQuestion, importer: ImportModel) {
    val name = room.name
    if (name == null) {
        Title("“${room.words}”", importer::letGo)
        Wide("Use as a room name", primary = false, onClick = importer::useAsRoom)
        return
    }
    var typed by remember(name) { mutableStateOf(name) }
    OutlinedTextField(
        typed, { typed = it.take(60) }, Modifier.fillMaxWidth(), label = { Text("Room name") }, singleLine = true, isError = room.problem != null, supportingText = room.problem?.let { { Text(it) } },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { importer.nameRoom(typed) }),
    )
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) { TextButton(importer::notARoom) { Text("Not a room") }; Button({ importer.nameRoom(typed) }) { Text("Done") } }
}

@Composable
private fun SizeOf(state: ImportState, importer: ImportModel, onDone: () -> Unit) {
    var width by remember { mutableStateOf(state.width) }
    var depth by remember { mutableStateOf(state.depth) }
    AlertDialog(
        onDismissRequest = onDone, title = { Text("Plan size") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(T.space3.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) { Number("Width (ft)", width, { width = it }) {}; Number("Depth (ft)", depth, { depth = it }) {} }
                Text(state.sizeNote)
            }
        },
        confirmButton = { TextButton({ importer.resize(width, depth); onDone() }) { Text("Done") } },
        dismissButton = { TextButton(onDone) { Text("Cancel") } },
    )
}
