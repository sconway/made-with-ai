package app.decorait.android

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import app.decorait.core.AreaModel
import app.decorait.core.AreaPanel
import app.decorait.core.AreaState
import app.decorait.core.Brush
import app.decorait.core.RedesignModel
import app.decorait.core.RedesignState
import app.decorait.core.area.Stroke as BrushStroke
import app.decorait.core.design.Catalog
import app.decorait.core.design.Tokens as T
import app.decorait.core.image.Pixels
import app.decorait.core.image.toBitmap
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** One thing in a picture: tap or brush it, then remove, change or paint it. */
@Composable
fun AreaScreen(state: AreaState, area: AreaModel, room: RedesignState, redesign: RedesignModel, premiumLeft: Int, onSignIn: () -> Unit) = BoxWithConstraints(Modifier.fillMaxSize().imePadding()) {
    BackHandler { area.close() }
    val tall = maxHeight
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = T.space4.dp), Arrangement.spacedBy(T.space2.dp), Alignment.CenterVertically) {
            Text("Edit one thing", Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
            TextButton(area::close) { Text("Cancel") }
        }
        Editor(state, area, Modifier.weight(1f).fillMaxWidth())
        Column(
            // Never more than the picture gets, however much there is to choose.
            Modifier.fillMaxWidth().background(Color(T.bgSecondary)).heightIn(max = tall * 0.48f).verticalScroll(rememberScrollState()).padding(horizontal = T.space4.dp, vertical = T.space3.dp),
            Arrangement.spacedBy(T.space2.dp), Alignment.CenterHorizontally,
        ) {
            Column(Modifier.widthIn(max = 720.dp).fillMaxWidth(), Arrangement.spacedBy(T.space2.dp)) {
                state.selected?.let { Text("Selected: $it", Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.titleMedium) }
                if (!state.hasSelection || state.taps.isNotEmpty() || state.painting) Text(state.hint, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
                Problem(room.error)
                if (room.canRetry) Wide("Try again", onClick = redesign::retry)
                if (!room.signedIn && (room.error != null || (!state.hasSelection && state.width > 0))) Wide("Sign in", primary = false) { onSignIn() }
                if (state.painting) Waiting(state, area) else if (state.hasSelection) Actions(state, area, room, redesign, premiumLeft)
                if (state.panel != AreaPanel.PAINT) Tools(state, area)
            }
        }
        // Always within reach, however far the colors scroll.
        if (state.panel == AreaPanel.PAINT && state.hasSelection && !state.painting) {
            val focus = LocalFocusManager.current
            Box(Modifier.fillMaxWidth().background(Color(T.bgSecondary)).padding(horizontal = T.space4.dp, vertical = T.space2.dp), Alignment.Center) {
                Box(Modifier.widthIn(max = 720.dp)) { Wide(state.paintLabel, state.canPaint) { focus.clearFocus(); area.paint() } }
            }
        }
    }
}

@Composable
private fun Waiting(state: AreaState, area: AreaModel) = Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically) {
    CircularProgressIndicator(Modifier.size(24.dp))
    Text(state.paintLabel, Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.titleMedium)
    TextButton(area::cancelPaint) { Text("Cancel") }
}

@Composable
private fun Actions(state: AreaState, area: AreaModel, room: RedesignState, redesign: RedesignModel, premiumLeft: Int) {
    val focus = LocalFocusManager.current
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
        Button(area::remove) { Text("Remove it") }
        FilterChip(state.panel == AreaPanel.CHANGE, { area.toggle(AreaPanel.CHANGE) }, { Text("Change it…") }, Modifier.heightIn(min = 48.dp))
        FilterChip(state.panel == AreaPanel.PAINT, { area.toggle(AreaPanel.PAINT) }, { Text("Paint…") }, Modifier.heightIn(min = 48.dp))
    }
    when (state.panel) {
        AreaPanel.NONE -> {}
        AreaPanel.CHANGE -> {
            val apply = { focus.clearFocus(); area.change() }
            WordsBox(
                state.words, { area.state.value.words }, area::setWords, "How should it change?", "Make it green velvet", lines = 1,
                keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Go), onDone = apply,
            )
            Wide("Apply", state.canChange, onClick = apply)
            if (state.fromQuickEdit) Premium(room.quickEditPremium, redesign::setQuickEditPremium, room.signedIn, premiumLeft)
            else Premium(room.premium, redesign::setPremium, room.signedIn, premiumLeft)
        }
        AreaPanel.PAINT -> Paints(state, area)
    }
}

@Composable
private fun Paints(state: AreaState, area: AreaModel) {
    val focus = LocalFocusManager.current
    var picking by rememberSaveable { mutableStateOf(false) }
    Text("Paint color: ${state.colorName.ifEmpty { "pick one" }}", Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.titleMedium)
    Text(state.note, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space1.dp)) {
        Catalog.paintSwatches.forEach { c ->
            val chosen = state.color.equals(c.hex, ignoreCase = true)
            Box(
                Modifier.size(48.dp).clip(CircleShape).selectable(chosen, role = Role.RadioButton) { area.pickColor(c.hex) }.semantics { contentDescription = c.name }
                    .padding(3.dp).border(if (chosen) 3.dp else 0.dp, if (chosen) Color(T.accentPrimary) else Color.Transparent, CircleShape).padding(5.dp),
            ) { Swatch(c.hex, Modifier.fillMaxSize().clip(CircleShape)) }
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(T.space3.dp), verticalAlignment = Alignment.CenterVertically) {
        WordsBox(
            state.hex, { area.state.value.hex }, area::setHex, "Color code", "#A3B09A", Modifier.weight(1f), lines = 1,
            keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, imeAction = ImeAction.Done), onDone = { focus.clearFocus() },
        )
        TextButton({ picking = true }) { Text("Any color") }
    }
    if (picking) ColorDialog(state.color ?: "#A3B09A", { picking = false }) { area.pickColor(it); picking = false }
}

@Composable
private fun Tools(state: AreaState, area: AreaModel) = FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
    Row {
        Brush.entries.forEach { b ->
            val chosen = state.brush == b
            Box(Modifier.size(48.dp).clip(CircleShape).selectable(chosen, !state.painting, Role.RadioButton) { area.setBrush(b) }.semantics { contentDescription = b.label }, Alignment.Center) {
                Box(Modifier.size((8 + b.points / 6).dp).clip(CircleShape).background(Color(if (chosen) T.accentPrimary else T.textSecondary).copy(alpha = if (chosen) 1f else 0.5f)))
            }
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(T.space1.dp), verticalAlignment = Alignment.CenterVertically) {
        FilterChip(state.erasing, { area.setErasing(!state.erasing) }, { Text("Erase") }, Modifier.heightIn(min = 48.dp).semantics { stateDescription = if (state.erasing) "On. Brush over what shouldn’t be selected." else "Off" }, state.canErase)
        TextButton(area::undo, enabled = state.canUndo && !state.painting) { Text("Undo") }
        TextButton(area::clear, enabled = state.canUndo && !state.painting) { Text("Clear") }
    }
}

// ── The picture ─────────────────────────────────────────────────────────────

private const val MAX_ZOOM = 6f
/** A second finger this soon meant to zoom all along. */
private const val GRACE_MS = 400L
private val TINT = Color(99, 102, 241, 115)

@Composable
private fun Editor(state: AreaState, area: AreaModel, modifier: Modifier) {
    val photo by rememberPicture(state.picture?.path, 2048)
    val overlay = rememberPixels(state.preview ?: state.overlay)
    var zoom by remember(state.picture?.id) { mutableFloatStateOf(1f) }
    var pan by remember(state.picture?.id) { mutableStateOf(Offset.Zero) } // of the picture's middle from the screen's
    val shape by rememberUpdatedState(if (state.width > 0) state.width.toFloat() / state.height else 0f)
    val pulse by rememberInfiniteTransition(label = "tap").animateFloat(0.4f, 1f, infiniteRepeatable(tween(600), RepeatMode.Reverse), label = "tap")

    /** Where the picture is, for a view this size. */
    fun frame(view: Size, z: Float = zoom, p: Offset = pan): Rect {
        val w = min(view.width, view.height * shape)
        val size = Size(w * z, w / shape * z)
        return Rect(Offset((view.width - size.width) / 2 + p.x, (view.height - size.height) / 2 + p.y), size)
    }
    /** Not dragged off the screen. */
    fun held(view: Size, z: Float, p: Offset): Offset {
        val f = frame(view, z, Offset.Zero)
        val x = max(0f, (f.width - view.width) / 2)
        val y = max(0f, (f.height - view.height) / 2)
        return Offset(p.x.coerceIn(-x, x), p.y.coerceIn(-y, y))
    }

    Box(modifier.background(Color(T.bgTertiary)).clipToBounds()) {
        Canvas(
            Modifier.fillMaxSize()
                .semantics {
                    contentDescription = "${state.picture?.label ?: "Your room"}. ${state.selected?.let { "Selected: $it." } ?: "Nothing selected."}"
                    customActions = state.things.take(24).map { t -> CustomAccessibilityAction("${if (t.selected) "Let go of" else "Select"} ${t.name}") { area.pick(t.id); true } }
                }
                .pointerInput(state.picture?.id) {
                    awaitEachGesture {
                        val down = awaitFirstDown()
                        if (shape == 0f) return@awaitEachGesture
                        val view = Size(size.width.toFloat(), size.height.toFloat())
                        fun at(p: Offset) = frame(view).let { f -> ((p.x - f.left) / f.width).toDouble() to ((p.y - f.top) / f.height).toDouble() }
                        down.consume()
                        at(down.position).let { (x, y) -> area.touch(x, y, (frame(view).width / density).toDouble()) }
                        var brushing = true
                        while (true) {
                            val event = awaitPointerEvent()
                            val fingers = event.changes.filter { it.pressed }
                            if (fingers.isEmpty()) break
                            if (fingers.size > 1 && brushing) {
                                brushing = false
                                if (event.changes[0].uptimeMillis - down.uptimeMillis < GRACE_MS) area.cancelTouch() else area.lift()
                            }
                            if (brushing) event.changes.find { it.id == down.id && it.positionChanged() }?.let { change ->
                                (change.historical.map { it.position } + change.position).forEach { p -> at(p).let { (x, y) -> area.move(x, y) } }
                            } else if (fingers.size > 1) {
                                val next = (zoom * event.calculateZoom()).coerceIn(1f, MAX_ZOOM)
                                val centre = event.calculateCentroid(useCurrent = false) - Offset(view.width / 2, view.height / 2)
                                // What's between the fingers stays there.
                                pan = held(view, next, (pan - centre) * (next / zoom) + centre + event.calculatePan())
                                zoom = next
                            }
                            event.changes.forEach { it.consume() }
                        }
                        if (brushing) area.lift() else if (zoom < 1.05f) { zoom = 1f; pan = Offset.Zero }
                    }
                },
        ) {
            val picture = photo ?: return@Canvas
            if (shape == 0f) return@Canvas
            // The keyboard may have made the view smaller since.
            val f = frame(size, zoom, held(size, zoom, pan))
            whole(picture, f)
            drawIntoCanvas { it.saveLayer(Rect(Offset.Zero, size), Paint()) }
            overlay?.let { whole(it, f) }
            state.live.forEach { brushed(it, f) }
            drawIntoCanvas { it.restore() }
            state.taps.forEach { t ->
                val p = Offset(f.left + (t.x * f.width).toFloat(), f.top + (t.y * f.height).toFloat())
                drawCircle(Color.White.copy(alpha = pulse), 14.dp.toPx(), p)
                drawCircle(Color(T.accentPrimary).copy(alpha = pulse), 11.dp.toPx(), p)
            }
        }
        if (photo == null) CircularProgressIndicator(Modifier.align(Alignment.Center))
    }
}

private fun DrawScope.whole(image: ImageBitmap, f: Rect) = drawImage(
    image, dstOffset = IntOffset(f.left.roundToInt(), f.top.roundToInt()), dstSize = IntSize(f.width.roundToInt(), f.height.roundToInt()), filterQuality = FilterQuality.Medium,
)

/** Over the tint it's the same tint, not a darker one. */
private fun DrawScope.brushed(s: BrushStroke, f: Rect) {
    val blend = if (s.erase) BlendMode.Clear else BlendMode.Src
    val across = (s.size * f.width).toFloat()
    val spots = s.points.map { Offset(f.left + (it.x * f.width).toFloat(), f.top + (it.y * f.height).toFloat()) }
    if (spots.size == 1) return drawCircle(TINT, across / 2, spots[0], blendMode = blend)
    val path = Path().apply { moveTo(spots[0].x, spots[0].y); spots.drop(1).forEach { lineTo(it.x, it.y) } }
    drawPath(path, TINT, style = Stroke(across, cap = StrokeCap.Round, join = StrokeJoin.Round), blendMode = blend)
}

@Composable
private fun rememberPixels(pixels: Pixels?): ImageBitmap? = remember(pixels) { pixels?.toBitmap()?.asImageBitmap() }
