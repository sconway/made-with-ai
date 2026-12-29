package app.decorait.android

import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.provider.Settings
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.withSave
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.decorait.core.PickedPart
import app.decorait.core.PlanAsk
import app.decorait.core.PlanFeng
import app.decorait.core.PlanModel
import app.decorait.core.PlanState
import app.decorait.core.RoomFinish
import app.decorait.core.RoomModel
import app.decorait.core.SavedPlan
import app.decorait.core.design.Tokens as T
import app.decorait.core.image.PlanPen
import app.decorait.core.plan.DoorKind
import app.decorait.core.plan.PlanCatalog
import app.decorait.core.plan.PlanTool
import app.decorait.core.plan.PlanUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import kotlin.math.roundToInt

/** The saved floor plans, or the one being drawn. */
@Composable
fun PlanScreen(state: PlanState, plans: PlanModel, rooms: RoomModel, onSignIn: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    fun read(uri: Uri?, use: (ByteArray) -> Unit, failed: () -> Unit) {
        uri ?: return
        scope.launch {
            val bytes = withContext(Dispatchers.IO) { try { context.contentResolver.openInputStream(uri)?.use { it.readBytes() } } catch (_: IOException) { null } catch (_: SecurityException) { null } }
            if (bytes == null) failed() else use(bytes)
        }
    }
    val files = rememberLauncherForActivityResult(OpenDocument()) { uri -> read(uri, { plans.openFile(nameOf(context, uri!!), it) }, plans::fileFailed) }
    val pictures = rememberLauncherForActivityResult(PickVisualMedia()) { read(it, plans::addPicture, plans::pictureFailed) }
    fun launch(how: () -> Unit) = try { how() } catch (_: ActivityNotFoundException) { Toast.makeText(context, "There’s no app on this phone for that.", Toast.LENGTH_LONG).show() }
    val openFile = { launch { files.launch(arrayOf("*/*")) /* a DXF has no type phones agree on */ } }

    val importing by plans.importer.state.collectAsStateWithLifecycle()
    Box(Modifier.fillMaxSize()) {
        if (importing.open) ImportScreen(importing, plans.importer)
        else if (state.editing) Editor(state, plans, rooms, openFile) { launch { pictures.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) } }
        else SavedPlans(state, plans, openFile, onSignIn)
        state.busy?.let { Busy(it, Modifier.align(Alignment.Center)) }
    }

    state.ask?.let { Ask(it, plans::answer, plans::dismiss) }
    state.file?.let { Ready(it, plans::shared) }
    LaunchedEffect(state.said) { state.said?.let { Toast.makeText(context, it, if (it.length > 40) Toast.LENGTH_LONG else Toast.LENGTH_SHORT).show(); plans.heard() } }
}

@Composable
internal fun Ask(ask: PlanAsk, onAnswer: (String) -> Unit, onDismiss: () -> Unit) {
    // All picked, so typing replaces it.
    var words by remember(ask) { mutableStateOf(TextFieldValue(ask.field.orEmpty(), TextRange(0, ask.field.orEmpty().length))) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(ask) { if (ask.field != null) focus.requestFocus() }
    AlertDialog(
        onDismissRequest = onDismiss, title = { Text(ask.title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(T.space3.dp)) {
                ask.text?.let { Text(it) }
                if (ask.field != null) OutlinedTextField(
                    words, { if (it.text.length <= ask.limit) words = it }, Modifier.fillMaxWidth().focusRequester(focus), label = { Text(ask.hint) }, singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { onAnswer(words.text) }),
                )
            }
        },
        confirmButton = { TextButton({ onAnswer(words.text) }) { Text(ask.yes, color = if (ask.destructive) Color(T.statusError) else MaterialTheme.colorScheme.primary) } },
        dismissButton = if (ask.tells) null else ({ TextButton(onDismiss) { Text("Cancel") } }),
    )
}

/** What the file is called, with its ending. */
private fun nameOf(context: Context, uri: Uri): String =
    try { context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } } catch (_: SecurityException) { null } ?: uri.lastPathSegment.orEmpty()

private fun typeOf(path: String) = when (path.substringAfterLast('.')) { "png" -> "image/png"; "svg" -> "image/svg+xml"; "csv" -> "text/csv"; else -> "application/json" }

@Composable
internal fun Ready(path: String, onDone: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val keeper = rememberLauncherForActivityResult(CreateDocument(typeOf(path))) { to ->
        if (to != null) scope.launch {
            val kept = withContext(Dispatchers.IO) { copyTo(context, File(path), to) }
            Toast.makeText(context, if (kept) "File saved." else "The file wasn’t saved. Try again in a moment.", Toast.LENGTH_LONG).show()
            onDone()
        }
    }
    AlertDialog(
        onDismissRequest = onDone, title = { Text("Your file is ready") }, text = { Text(File(path).name) },
        confirmButton = { TextButton({ sendFile(context, path, typeOf(path)); onDone() }) { Text("Share") } },
        dismissButton = {
            TextButton({ try { keeper.launch(File(path).name) } catch (_: ActivityNotFoundException) { Toast.makeText(context, "There’s no app on this phone for that.", Toast.LENGTH_LONG).show() } }) { Text("Save to phone") }
        },
    )
}

// ── The list ────────────────────────────────────────────────────────────────

@Composable
private fun SavedPlans(state: PlanState, plans: PlanModel, onOpenFile: () -> Unit, onSignIn: () -> Unit) {
    LaunchedEffect(state.signedIn) { plans.refresh() }
    LazyVerticalGrid(
        GridCells.Adaptive(150.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(T.space4.dp),
        verticalArrangement = Arrangement.spacedBy(T.space3.dp), horizontalArrangement = Arrangement.spacedBy(T.space3.dp),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column(verticalArrangement = Arrangement.spacedBy(T.space3.dp)) {
                Text("Floor plans", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
                if (state.signedIn) {
                    state.working?.let { Wide("Continue “$it”" + if (state.unsaved) " (not saved)" else "", onClick = plans::carryOn) }
                    Wide("New floor plan", primary = state.working == null, onClick = plans::new)
                    TextButton(onOpenFile) { Text("Open a layout, DXF or PDF file") }
                }
            }
        }
        if (state.saved.isNullOrEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
            if (state.loading) Box(Modifier.fillMaxWidth().padding(T.space6.dp), Alignment.Center) { CircularProgressIndicator() }
            else Column(Modifier.fillMaxWidth().padding(vertical = T.space6.dp), Arrangement.spacedBy(T.space3.dp), Alignment.CenterHorizontally) {
                Text(state.listTitle, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
                Text(state.listText, color = Color(T.textSecondary), textAlign = TextAlign.Center)
                if (!state.signedIn) Wide("Sign in", onClick = onSignIn) else if (state.failed) Wide("Try again", onClick = plans::refresh)
            }
        }
        items(state.saved.orEmpty(), key = { it.id }) { Card(it, state.openingId, plans) }
    }
}

@Composable
private fun Card(plan: SavedPlan, opening: String?, plans: PlanModel) {
    val shape = MaterialTheme.shapes.medium
    var menu by remember { mutableStateOf(false) }
    Column(Modifier.clip(shape).background(Color(T.bgSecondary)).border(1.dp, Color(T.borderSubtle), shape).clickable(opening == null, onClickLabel = "Open", role = Role.Button) { plans.open(plan.id) }) {
        Box(Modifier.fillMaxWidth().aspectRatio(4f / 3).background(Color.White), Alignment.Center) {
            val picture by rememberPicture(plan.preview, 320)
            picture?.let { androidx.compose.foundation.Image(it, null, Modifier.fillMaxSize().padding(T.space2.dp)) }
            if (opening == plan.id) CircularProgressIndicator()
        }
        Row(Modifier.padding(start = T.space3.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(vertical = T.space2.dp)) {
                Text(plan.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
                plan.line?.let { Text(it, color = Color(T.textSecondary), maxLines = 1, style = MaterialTheme.typography.bodyMedium) }
            }
            Box {
                IconButton({ menu = true }, Modifier.size(48.dp).semantics { contentDescription = "More for ${plan.name}" }) { Text("⋮") }
                DropdownMenu(menu, { menu = false }) { DropdownMenuItem({ Text("Delete") }, { menu = false; plans.delete(plan.id) }) }
            }
        }
    }
}

// ── The editor ──────────────────────────────────────────────────────────────

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Editor(state: PlanState, plans: PlanModel, rooms: RoomModel, onOpenFile: () -> Unit, onPicture: () -> Unit) {
    var options by rememberSaveable { mutableStateOf(false) }
    var furniture by rememberSaveable { mutableStateOf(false) }
    BackHandler { if (state.walking) plans.backOut() else if (state.scene != null) plans.close3d() else if (state.picked != null || state.drawing) { plans.stopDrawing(); plans.letGo() } else plans.close() }
    BoxWithConstraints(Modifier.fillMaxSize().background(Color(T.bgPrimary))) {
        val wide = maxWidth >= WIDE
        Column(Modifier.fillMaxSize()) {
            Bar(state, plans, rooms, onOpenFile, onPicture) { options = true }
            if (state.scene == null) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = T.space3.dp), Arrangement.spacedBy(T.space2.dp)) {
                PlanTool.entries.forEach { tool ->
                    val locked = state.locked(tool)
                    FilterChip(state.tool == tool, { plans.use(tool) }, { Text(if (locked) "${tool.label} 🔒" else tool.label) }, Modifier.heightIn(min = 48.dp).then(if (locked) Modifier.semantics { contentDescription = "${tool.label}, needs a subscription" } else Modifier))
                }
            }
            Row(Modifier.weight(1f)) {
                Column(Modifier.weight(1f).fillMaxHeight()) {
                    Paper(state, plans, rooms::open, Modifier.weight(1f).fillMaxWidth())
                    if (!wide && state.scene == null) Box(Modifier.fillMaxWidth().background(Color(T.bgSecondary)).imePadding()) { Part(state, plans) { furniture = true } }
                }
                if (wide && state.scene == null) Column(Modifier.width(320.dp).fillMaxHeight().background(Color(T.bgSecondary))) {
                    Part(state, plans, null)
                    HorizontalDivider()
                    Furniture(plans, Modifier.weight(1f)) {}
                }
            }
        }
    }
    if (options) Sheet({ options = false }) { Options(state, plans) }
    if (furniture) ModalBottomSheet({ furniture = false }, containerColor = Color(T.bgPrimary)) { Furniture(plans, Modifier.heightIn(max = 560.dp)) { furniture = false } }
    state.feng?.let { feng -> Sheet(plans::closeFeng) { Feng(feng, plans) } }
}

/** What's being done, in the middle of the screen. */
@Composable
internal fun Busy(words: String, modifier: Modifier) = Row(
    modifier.clip(MaterialTheme.shapes.medium).background(Color(T.bgPrimary)).border(1.dp, Color(T.borderSubtle), MaterialTheme.shapes.medium).padding(T.space4.dp)
        .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
    Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically,
) { CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp); Text(words) }

@Composable
private fun Bar(state: PlanState, plans: PlanModel, rooms: RoomModel, onOpenFile: () -> Unit, onPicture: () -> Unit, onOptions: () -> Unit) =
    Row(Modifier.fillMaxWidth().padding(horizontal = T.space1.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(plans::close, Modifier.size(48.dp).semantics { contentDescription = "Back to your floor plans" }) { Text("←", style = MaterialTheme.typography.titleLarge) }
        Text(state.title + if (state.unsaved) " •" else "", Modifier.weight(1f).semantics { heading(); contentDescription = state.title + if (state.unsaved) ", not saved" else "" }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
        IconButton(plans::undo, Modifier.size(48.dp).semantics { contentDescription = "Undo" }, state.canUndo) { Text("↶", style = MaterialTheme.typography.titleLarge) }
        IconButton(plans::redo, Modifier.size(48.dp).semantics { contentDescription = "Redo" }, state.canRedo) { Text("↷", style = MaterialTheme.typography.titleLarge) }
        TextButton(plans::save, enabled = !state.blank && state.busy == null) { Text("Save") }
        var menu by remember { mutableStateOf(false) }
        Box {
            IconButton({ menu = true }, Modifier.size(48.dp).semantics { contentDescription = "More" }) { Text("⋮", style = MaterialTheme.typography.titleLarge) }
            DropdownMenu(menu, { menu = false }) {
                @Composable fun choice(text: String, enabled: Boolean = true, then: () -> Unit) = DropdownMenuItem({ Text(text) }, { menu = false; then() }, enabled = enabled)
                choice("Render a room", !state.empty, rooms::open)
                choice("Feng shui analysis", !state.empty, plans::fengShui)
                choice("Trace a picture", then = onPicture)
                HorizontalDivider()
                choice("Export as PNG", !state.empty, plans::exportPng)
                choice("Export as SVG", !state.empty, plans::exportSvg)
                choice("Save layout as file", !state.blank, plans::exportFile)
                choice("Open a layout, DXF or PDF", then = onOpenFile)
                HorizontalDivider()
                choice("Select all", !state.empty, plans::selectAll)
                choice("Paste", state.canPaste, plans::paste)
                choice("Options", then = onOptions)
                choice("Clear", !state.empty, plans::clearAll)
            }
        }
    }

/** One finger draws or drags; a second one takes that back, and both move and zoom the view. All in dp. */
internal fun Modifier.fingers(press: (Double, Double) -> Unit, moveTo: (Double, Double) -> Unit, lift: (Double, Double) -> Unit, takeBack: () -> Unit, pinch: (by: Double, x: Double, y: Double, dx: Double, dy: Double) -> Unit) = pointerInput(Unit) {
    fun dp(px: Float) = (px / density).toDouble()
    awaitEachGesture {
        val down = awaitFirstDown()
        down.consume()
        press(dp(down.position.x), dp(down.position.y))
        var last = down.position
        var two = false
        while (true) {
            val event = awaitPointerEvent()
            if (event.changes.any { it.isConsumed }) { takeBack(); return@awaitEachGesture }
            val touching = event.changes.count { it.pressed }
            if (touching > 1 && !two) { two = true; takeBack() }
            if (two) {
                if (touching > 1) {
                    val at = event.calculateCentroid(useCurrent = false)
                    val pan = event.calculatePan()
                    pinch(event.calculateZoom().toDouble(), dp(at.x + pan.x), dp(at.y + pan.y), dp(pan.x), dp(pan.y))
                }
            } else event.changes.find { it.id == down.id }?.let { if (it.positionChanged()) { last = it.position; moveTo(dp(last.x), dp(last.y)) } }
            event.changes.forEach { it.consume() }
            if (touching == 0) break
        }
        if (!two) lift(dp(last.x), dp(last.y))
    }
}

@Composable
private fun Paper(state: PlanState, plans: PlanModel, onRender: () -> Unit, modifier: Modifier) {
    val density = LocalDensity.current
    val pen = remember { PlanPen() }
    val pictures = tracedPictures(state.base)
    Box(modifier.clipToBounds().background(Color.White).onSizeChanged { with(density) { plans.size(it.width.toDp().value.toDouble(), it.height.toDp().value.toDouble()) } }) {
        state.scene?.let { scene -> AndroidView(::WorkshopView, Modifier.fillMaxSize()) { it.view = scene } }
        Canvas(
            Modifier.fillMaxSize().semantics { contentDescription = state.described }.fingers(plans::press, plans::moveTo, plans::lift, plans::takeBack, plans::pinch),
        ) {
            if (state.scene != null) return@Canvas
            val by = density.density * state.zoom.toFloat()
            drawIntoCanvas { c ->
                c.nativeCanvas.withSave {
                    translate(state.panX.toFloat() * density.density, state.panY.toFloat() * density.density)
                    scale(by, by)
                    for (layer in listOf(state.back, state.base, state.over)) pen.draw(this, layer) { pictures[it.path] }
                }
            }
        }
        if (state.empty && !state.drawing && state.scene == null) Column(Modifier.align(Alignment.Center).padding(T.space6.dp), Arrangement.spacedBy(T.space1.dp), Alignment.CenterHorizontally) {
            Text("Start drawing, or trace a picture of a plan", fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
            Text(state.hint, color = Color(T.textSecondary), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
        } else if (state.hint.isNotEmpty()) Text(state.hint, Modifier.align(Alignment.TopStart).padding(T.space2.dp).widthIn(max = 272.dp).background(Color.White.copy(alpha = 0.8f)).padding(horizontal = 6.dp, vertical = 4.dp), color = Color(T.textSecondary), style = MaterialTheme.typography.bodySmall)
        Column(Modifier.align(Alignment.BottomStart).padding(T.space2.dp), Arrangement.spacedBy(T.space2.dp)) {
            if (state.walking) Button(onRender, Modifier.heightIn(min = 48.dp), shape = MaterialTheme.shapes.medium) { Text("Render this view") }
            if (state.marked) {
                val context = LocalContext.current
                Button({ plans.walk(context.still) }, Modifier.heightIn(min = 48.dp), shape = MaterialTheme.shapes.medium) { Text("See this view") }
            }
            if (state.scene != null && state.canWalk) Walking(state, plans)
            Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
                Floors(state, plans, Modifier)
                val shown = state.scene != null
                TextButton({ if (shown) plans.close3d() else plans.open3d() }, Modifier.heightIn(min = 48.dp).clip(MaterialTheme.shapes.medium).background(Color.White.copy(alpha = 0.92f)).border(1.dp, Color(T.borderSubtle), MaterialTheme.shapes.medium).semantics { contentDescription = if (shown) "Back to the plan" else "3D view" }) { Text(if (shown) "Plan" else "3D") }
            }
        }
        Row(Modifier.align(Alignment.BottomEnd).padding(T.space2.dp).clip(MaterialTheme.shapes.medium).background(Color.White.copy(alpha = 0.92f)).border(1.dp, Color(T.borderSubtle), MaterialTheme.shapes.medium), verticalAlignment = Alignment.CenterVertically) {
            if (state.drawing) TextButton(plans::stopDrawing) { Text("Done") }
            IconButton(plans::zoomOut, Modifier.size(48.dp).semantics { contentDescription = if (state.walking) "Step back" else "Zoom out" }) { Text(if (state.walking) "↓" else "−", style = MaterialTheme.typography.titleLarge) }
            IconButton(plans::zoomIn, Modifier.size(48.dp).semantics { contentDescription = if (state.walking) "Step forward" else "Zoom in" }) { Text(if (state.walking) "↑" else "+", style = MaterialTheme.typography.titleLarge) }
            if (!state.walking) TextButton(plans::fit) { Text("Fit") }
        }
    }
}

/** The phone is set to show less motion. */
private val Context.still get() = Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

/** Into the floor at eye level and back out, and which room to stand in. */
@Composable
private fun Walking(state: PlanState, plans: PlanModel) = Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
    val context = LocalContext.current
    val box = Modifier.heightIn(min = 48.dp).clip(MaterialTheme.shapes.medium).background(Color.White.copy(alpha = 0.92f)).border(1.dp, Color(T.borderSubtle), MaterialTheme.shapes.medium)
    TextButton({ if (state.walking) plans.leaveWalk() else plans.walk(context.still) }, box) { Text(if (state.walking) "View from above" else "Walk through") }
    if (state.walking) Box {
        var menu by remember { mutableStateOf(false) }
        TextButton({ menu = true }, box.widthIn(max = 160.dp).semantics { contentDescription = "Room: ${state.walkLabel}" }) { Text(state.walkLabel, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        DropdownMenu(menu, { menu = false }) {
            state.walkRooms.forEach { r ->
                val here = r.key == state.walkRoom
                DropdownMenuItem({ Text(r.name, fontWeight = if (here) FontWeight.SemiBold else null) }, { menu = false; plans.walkTo(r.key) }, Modifier.semantics { selected = here }, trailingIcon = if (here) ({ Text("✓", Modifier.clearAndSetSemantics {}) }) else null)
            }
        }
    }
}

/** Which floor is on screen, and the others. */
@Composable
private fun Floors(state: PlanState, plans: PlanModel, modifier: Modifier) = Box(modifier.clip(MaterialTheme.shapes.medium).background(Color.White.copy(alpha = 0.92f)).border(1.dp, Color(T.borderSubtle), MaterialTheme.shapes.medium)) {
    var menu by remember { mutableStateOf(false) }
    TextButton({ menu = true }, Modifier.heightIn(min = 48.dp).widthIn(max = 140.dp).semantics { contentDescription = if (state.severalFloors) "Floors: ${state.shownLabel}" else "Floors" }) { Text(state.shownLabel, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    DropdownMenu(menu, { menu = false }) {
        @Composable fun choice(text: String, red: Boolean = false, then: () -> Unit) = DropdownMenuItem({ Text(text, color = if (red) Color(T.statusError) else Color.Unspecified) }, { menu = false; then() })
        // The menu stays, to turn one and then add a floor.
        @Composable fun toggle(text: String, on: Boolean, set: (Boolean) -> Unit) =
            DropdownMenuItem({ Text(text) }, { set(!on) }, Modifier.semantics { toggleableState = if (on) ToggleableState.On else ToggleableState.Off }, trailingIcon = { Checkbox(on, null, Modifier.clearAndSetSemantics {}) })
        if (state.severalFloors) {
            @Composable fun floor(name: String, shown: Boolean, show: () -> Unit) =
                DropdownMenuItem({ Text(name, fontWeight = if (shown) FontWeight.SemiBold else null) }, { menu = false; show() }, Modifier.semantics { selected = shown }, trailingIcon = if (shown) ({ Text("✓", Modifier.clearAndSetSemantics {}) }) else null)
            if (state.scene != null && !state.walking) floor("All floors", state.allFloors, plans::showAllFloors)
            state.floors.forEach { f -> floor(f.name, f.shown && !state.allFloors) { plans.showFloor(f.id) } }
            HorizontalDivider()
        }
        choice("Add a floor above") { plans.addFloor(true) }
        choice("Add a basement") { plans.addFloor(false) }
        toggle("Start with the outside walls", state.copiesOutside, plans::copyOutside)
        if (state.severalFloors && !state.allFloors) {
            if (state.scene == null) toggle(state.underLabel, state.showsUnder, plans::showUnder)
            HorizontalDivider()
            choice("Rename ${state.floorLabel}", then = plans::renameFloor)
            choice("Delete ${state.floorLabel}", red = true, then = plans::deleteFloor)
        }
    }
}

/** What's picked and what can be done with it, or how to add furniture. */
@Composable
private fun Part(state: PlanState, plans: PlanModel, onFurniture: (() -> Unit)?) = Column(
    Modifier.fillMaxWidth().heightIn(max = 260.dp).verticalScroll(rememberScrollState()).padding(horizontal = T.space4.dp, vertical = T.space2.dp), Arrangement.spacedBy(T.space1.dp),
) {
    val part = state.picked
    if (part == null) {
        state.doorToPlace?.let { DoorType("New door", it, plans::placeDoors) }
        state.room?.let { room ->
            // The buttons go under a long name, or one in large text.
            FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
                Text(room, Modifier.align(Alignment.CenterVertically), style = MaterialTheme.typography.titleMedium)
                Row {
                    if (state.canStand) TextButton(plans::standHere, Modifier.heightIn(min = 48.dp)) { Text("Stand here") }
                    TextButton(plans::nameRoom, Modifier.heightIn(min = 48.dp)) { Text("Name room") }
                }
            }
        }
        state.finish?.let { Finishes(it, state.floorPictures, plans) }
        if (onFurniture != null) Wide("Add furniture", primary = false, onClick = onFurniture)
        else if (state.room == null && state.doorToPlace == null) Text("Nothing is selected.", Modifier.padding(vertical = T.space3.dp), color = Color(T.textSecondary))
        return@Column
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(part.title, Modifier.weight(1f).semantics { heading(); liveRegion = LiveRegionMode.Polite }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
        TextButton(plans::letGo) { Text("Done") }
    }
    part.door?.let { DoorType("Type", it, plans::turnInto) }
    if (part.width != null) key(part.id) { Sizes(part, state.unit, plans) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space1.dp)) {
        @Composable fun act(text: String, description: String = text, red: Boolean = false, then: () -> Unit) =
            TextButton(then, Modifier.heightIn(min = 48.dp).semantics { contentDescription = description }) { Text(text, color = if (red) Color(T.statusError) else MaterialTheme.colorScheme.primary) }
        if (part.turns) { act("↺ 45°", "Rotate 45 degrees left") { plans.turn(-45.0) }; act("↻ 45°", "Rotate 45 degrees right") { plans.turn(45.0) } }
        part.reverse?.let { act(it, then = plans::reverseDoor) }
        if (part.inverts) act("Invert swing", then = plans::invertDoor)
        part.stairsDown?.let { act(if (it) "Make them go up" else "Make them go down", then = plans::flipStairs) }
        if (part.isLabel) act("Edit text", then = plans::renameLabel)
        if (part.copies) { act("Duplicate", then = plans::duplicate); act("Copy", then = plans::copy) }
        if (part.turns) act("Mirror", then = plans::mirror)
        if (part.detaches) act("Detach", then = plans::detach)
        part.snapLabel?.let { act(it, then = plans::snapToPicture); act("Center", "Center the picture", then = plans::centerPicture) }
        act("Delete", red = true, then = plans::deletePicked)
    }
    part.opacity?.let {
        if (part.unseen) Text("This phone can’t show this picture. It’s kept in the plan.", color = Color(T.textSecondary))
        Text("Opacity ${(it * 100).roundToInt()}%", style = MaterialTheme.typography.bodyMedium)
        Slider(it.toFloat(), { v -> plans.fade(v.toDouble()) }, Modifier.semantics { contentDescription = "Opacity" })
        Text("Drag a corner until the picture’s rooms are the right size, turn on snapping, then trace the walls with the Wall tool.", color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
    }
}

/** The floor and wall color of the room that was tapped. */
@Composable
private fun Finishes(finish: RoomFinish, pictures: Map<String, String>, plans: PlanModel) {
    var picking by rememberSaveable { mutableStateOf(false) }
    @Composable fun swatch(name: String, on: Boolean, pick: () -> Unit, look: @Composable () -> Unit) = Box(
        Modifier.size(48.dp).clip(MaterialTheme.shapes.small).selectable(on, role = Role.RadioButton, onClick = pick).semantics { contentDescription = name }
            .border(if (on) 3.dp else 0.dp, if (on) Color(T.accentPrimary) else Color.Transparent, MaterialTheme.shapes.small).padding(5.dp),
    ) { look() }
    @Composable fun none(name: String, on: Boolean, pick: () -> Unit) = swatch(name, on, pick) {
        val line = Color(T.statusError)
        Canvas(Modifier.fillMaxSize().clip(MaterialTheme.shapes.small).background(Color.White).border(1.dp, Color(T.borderPrimary), MaterialTheme.shapes.small)) { drawLine(line, Offset(0f, size.height), Offset(size.width, 0f), 2.dp.toPx()) }
    }
    Text(finish.floorLabel, style = MaterialTheme.typography.bodyMedium)
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).selectableGroup()) {
        none("No floor picked", finish.floor == null) { plans.pickFloor(null) }
        PlanCatalog.floors.forEach { f ->
            swatch(f.name, f.id == finish.floor?.id, { plans.pickFloor(f.id) }) { Swatch(f.color, Modifier.fillMaxSize()); Picture(pictures[f.id], null, Modifier.fillMaxSize().clip(MaterialTheme.shapes.small), 96) }
        }
    }
    Text(finish.wallLabel, style = MaterialTheme.typography.bodyMedium)
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).selectableGroup()) {
        none("No wall color picked", finish.wall == null) { plans.pickWalls(null) }
        PlanCatalog.paints.forEach { w -> swatch(w.name, w.id == finish.wall?.id, { plans.pickWalls(w.id) }) { Swatch(w.color, Modifier.fillMaxSize()) } }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space1.dp)) {
        TextButton({ picking = true }, Modifier.heightIn(min = 48.dp)) {
            finish.wall?.takeIf { it.own }?.let { Swatch(it.color, Modifier.padding(end = T.space2.dp).size(24.dp)) }
            Text("Your own color")
        }
        TextButton(plans::finishEveryRoom, Modifier.heightIn(min = 48.dp), enabled = finish.any) { Text("Use in every room") }
    }
    if (picking) ColorDialog(finish.wall?.color ?: "#a3b18f", { picking = false }) { plans.pickWalls(it); picking = false }
}

@Composable
private fun Sizes(part: PickedPart, unit: PlanUnit, plans: PlanModel) = Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
    val short = if (unit == PlanUnit.FEET) "ft" else "m"
    var width by remember(part.width) { mutableStateOf(part.width.orEmpty()) }
    var depth by remember(part.depth) { mutableStateOf(part.depth.orEmpty()) }
    var turn by remember(part.rotation) { mutableStateOf(part.rotation.orEmpty()) }
    var tall by remember(part.tall) { mutableStateOf(part.tall.orEmpty()) }
    var sill by remember(part.sill) { mutableStateOf(part.sill.orEmpty()) }
    val typed = { plans.typing(part.id, width, part.depth?.let { depth }, part.rotation?.let { turn }, part.tall?.let { tall }, part.sill?.let { sill }) }
    val send = {
        val now = plans.finishTyping()
        if (now != null && now.id == part.id) { width = now.width.orEmpty(); depth = now.depth.orEmpty(); turn = now.rotation.orEmpty(); tall = now.tall.orEmpty(); sill = now.sill.orEmpty() }
    }
    // Feet and inches need their marks.
    val keys = if (unit == PlanUnit.FEET) KeyboardType.Text else KeyboardType.Decimal
    Number("Width ($short)", width, { width = it; typed() }, onDone = send)
    if (part.depth != null) Number("Depth ($short)", depth, { depth = it; typed() }, onDone = send)
    if (part.rotation != null) Number("Angle (°)", turn, { turn = it; typed() }, onDone = send)
    if (part.tall != null) Number("Height", tall, { tall = it; typed() }, keys, 12, send)
    if (part.sill != null) Number("Off floor", sill, { sill = it; typed() }, keys, 12, send)
}

/** What kind of door it is, and the others it can be. */
@Composable
private fun DoorType(name: String, kind: DoorKind, onPick: (DoorKind) -> Unit) = Box {
    var open by remember { mutableStateOf(false) }
    TextButton({ open = true }, Modifier.heightIn(min = 48.dp).semantics { contentDescription = "${if (name == "Type") "Door type" else name}, ${kind.choice}" }) { Text("$name: ${kind.choice} ▾") }
    DropdownMenu(open, { open = false }) {
        DoorKind.entries.forEach { k ->
            DropdownMenuItem({ Text(k.choice) }, { open = false; onPick(k) }, Modifier.heightIn(min = 48.dp).semantics { selected = k == kind }, trailingIcon = if (k == kind) ({ Text("✓") }) else null)
        }
    }
}

@Composable
internal fun RowScope.Number(label: String, value: String, onChange: (String) -> Unit, keys: KeyboardType = KeyboardType.Decimal, most: Int = 7, onDone: () -> Unit) {
    val focus = LocalFocusManager.current
    var had by remember { mutableStateOf(false) }
    OutlinedTextField(
        value, { onChange(it.take(most)) }, Modifier.weight(1f).onFocusChanged { if (had && !it.isFocused) onDone(); had = it.isFocused }, label = { Text(label, maxLines = 1) }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = keys, imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
    )
}

@Composable
private fun Furniture(plans: PlanModel, modifier: Modifier, onAdded: () -> Unit) {
    var category by rememberSaveable { mutableStateOf(PlanCatalog.categories.first()) }
    Column(modifier.padding(top = T.space2.dp)) {
        Text("Furniture", Modifier.padding(horizontal = T.space4.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = T.space4.dp), Arrangement.spacedBy(T.space2.dp)) {
            PlanCatalog.categories.forEach { FilterChip(category == it, { category = it }, { Text(plans.categoryName(it)) }) }
        }
        LazyVerticalGrid(GridCells.Adaptive(100.dp), contentPadding = PaddingValues(T.space4.dp), verticalArrangement = Arrangement.spacedBy(T.space2.dp), horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
            items(plans.furniture(category), key = { it.id }) { piece ->
                val drawing = remember(piece.id) { plans.drawing(piece) }
                Column(
                    Modifier.clip(MaterialTheme.shapes.medium).border(1.dp, Color(T.borderSubtle), MaterialTheme.shapes.medium).background(Color.White)
                        .clickable(onClickLabel = "Add", role = Role.Button) { plans.add(piece); onAdded() }.padding(T.space2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    PlanPreview(drawing, null, Modifier.fillMaxWidth().aspectRatio(1.4f))
                    Text(piece.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}

@Composable
private fun Options(state: PlanState, plans: PlanModel) {
    Text("Options", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
    @Composable fun toggle(text: String, on: Boolean, set: (Boolean) -> Unit) =
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Switch) { set(!on) }.semantics(mergeDescendants = true) { toggleableState = if (on) ToggleableState.On else ToggleableState.Off }, verticalAlignment = Alignment.CenterVertically) {
            Text(text, Modifier.weight(1f))
            Switch(on, null, Modifier.clearAndSetSemantics {})
        }
    @Composable fun slide(text: String, at: Int, range: IntRange, says: String = "$at", set: (Int) -> Unit) = Column {
        Text("$text: $says")
        Slider(at.toFloat(), { set(it.roundToInt()) }, Modifier.semantics { contentDescription = text; stateDescription = says }, valueRange = range.first.toFloat()..range.last.toFloat())
    }
    toggle("Show grid", state.grid, plans::showGrid)
    toggle("Show dimensions", state.dimensions, plans::showDimensions)
    toggle("Snap to grid, corners and walls", state.snaps, plans::snap)
    if (state.snaps) slide("Snap distance", state.snapReach, PlanState.SNAP_REACH, set = plans::snapReach)
    slide("Wall thickness", state.wall, PlanState.WALLS, state.wallLabel, plans::wallThickness)
    Ceiling(state, plans)
    Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("Units", Modifier.weight(1f))
        PlanUnit.entries.forEach { FilterChip(state.unit == it, { plans.measure(it) }, { Text(it.label) }) }
    }
    toggle("Include dimensions in exports", state.withDimensions, plans::withDimensions)
}

/** How high this floor's ceiling is. Empty is the usual, shown faintly. */
@Composable
private fun Ceiling(state: PlanState, plans: PlanModel) = Row(horizontalArrangement = Arrangement.spacedBy(T.space3.dp), verticalAlignment = Alignment.CenterVertically) {
    val focus = LocalFocusManager.current
    var text by remember(state.ceiling) { mutableStateOf(state.ceiling) }
    var had by remember { mutableStateOf(false) }
    val done = { plans.finishTyping(); text = plans.state.value.ceiling }
    // Closing the sheet is done typing too.
    DisposableEffect(Unit) { onDispose { plans.finishTyping() } }
    Text(state.ceilingLabel, Modifier.weight(1f).clearAndSetSemantics {})
    OutlinedTextField(
        text, { text = it.take(12); plans.typingCeiling(text) },
        Modifier.width(132.dp).onFocusChanged { if (had && !it.isFocused) done(); had = it.isFocused }.semantics { contentDescription = state.ceilingLabel },
        placeholder = { Text(state.usualCeiling, color = Color(T.textSecondary)) }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = if (state.unit == PlanUnit.FEET) KeyboardType.Text else KeyboardType.Decimal, imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
    )
}

@Composable
private fun Feng(feng: PlanFeng, plans: PlanModel) {
    fun ink(score: Int) = Color(if (score >= 7) T.statusSuccess else if (score >= 4) T.statusWarning else T.statusError)
    Text("Feng shui analysis", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
    Row(horizontalArrangement = Arrangement.spacedBy(T.space4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("${feng.score}/10", color = ink(feng.score), fontWeight = FontWeight.Bold, style = MaterialTheme.typography.headlineMedium)
        Text(feng.summary, Modifier.weight(1f))
    }
    val better = feng.better
    val score = feng.betterScore
    if (better != null && score != null) {
        Row(horizontalArrangement = Arrangement.spacedBy(T.space3.dp)) {
            for ((title, drawing, points) in listOf(Triple("Current layout", feng.now, feng.score), Triple("Suggested layout", better, score))) Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(title, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                PlanPreview(drawing, title, Modifier.fillMaxWidth().aspectRatio(1f).background(Color.White).border(1.dp, Color(T.borderSubtle)))
                Text("$points/10", color = ink(points), fontWeight = FontWeight.SemiBold)
            }
        }
        Wide("Apply suggested layout", onClick = plans::applyBetter)
    }
    if (feng.tips.isNotEmpty()) Text("Recommendations", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    feng.tips.forEach { tip ->
        Column(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium).background(Color(T.bgSecondary)).padding(T.space3.dp).semantics(mergeDescendants = true) {}) {
            Text("${tip.name} · ${tip.priority} priority", fontWeight = FontWeight.SemiBold)
            Text(tip.principle, color = Color(T.textAccent), style = MaterialTheme.typography.bodyMedium)
            Text(tip.text)
        }
    }
    feng.nothing?.let { Text(it) }
}

/** The narrowest a side-by-side layout needs. */
internal val WIDE: Dp = 720.dp
