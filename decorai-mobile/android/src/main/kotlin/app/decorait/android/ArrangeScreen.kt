package app.decorait.android

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import app.decorait.core.ArrangeLayer
import app.decorait.core.ArrangeModel
import app.decorait.core.ArrangeRing
import app.decorait.core.ArrangeState
import app.decorait.core.design.Tokens as T
import app.decorait.core.image.Pixels
import app.decorait.core.image.toBitmap
import kotlin.math.min

/** The furniture in a picture, dragged to where it should be. */
@Composable
fun ArrangeScreen(state: ArrangeState, arrange: ArrangeModel) = Column(Modifier.fillMaxSize()) {
    BackHandler { arrange.close() }
    Row(Modifier.fillMaxWidth().padding(horizontal = T.space4.dp), Arrangement.spacedBy(T.space2.dp), Alignment.CenterVertically) {
        Text("Rearrange", Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        TextButton({ arrange.close() }, enabled = !state.applying) { Text("Cancel") }
    }
    Room(state, arrange, Modifier.weight(1f).fillMaxWidth())
    Box(Modifier.fillMaxWidth().background(Color(T.bgSecondary)).padding(horizontal = T.space4.dp, vertical = T.space3.dp), Alignment.Center) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxWidth(), Arrangement.spacedBy(T.space2.dp)) {
            // Always room for two lines, so the picture doesn't jump as they change.
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically) {
                if (state.working) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                Text(state.status, Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.bodyMedium)
            }
            if (state.rotating) FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space1.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                TextButton({ arrange.turn(-1) }, Modifier.semantics { contentDescription = "Rotate 15 degrees left" }) { Text("↺ 15°") }
                Text(state.angle, Modifier.widthIn(min = 48.dp).semantics { liveRegion = LiveRegionMode.Polite }, textAlign = TextAlign.Center, style = MaterialTheme.typography.titleMedium)
                TextButton({ arrange.turn(1) }, Modifier.semantics { contentDescription = "Rotate 15 degrees right" }) { Text("↻ 15°") }
                TextButton(arrange::straighten, enabled = state.turned) { Text("As it was") }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp), verticalAlignment = Alignment.CenterVertically) {
                FilterChip(state.rotating, arrange::rotate, { Text("Rotate") }, Modifier.heightIn(min = 48.dp).semantics { stateDescription = if (state.rotating) "On" else "Off" }, state.canRotate)
                TextButton(arrange::undo, enabled = state.canUndo) { Text("Undo") }
                Box(Modifier.weight(1f)) { Wide(state.applyLabel, state.canApply, onClick = arrange::apply) }
            }
        }
    }
}

@Composable
private fun Room(state: ArrangeState, arrange: ArrangeModel, modifier: Modifier) {
    val photo by rememberPicture(state.picture?.path, 2048)
    val density = LocalDensity.current
    var view by remember { mutableStateOf(IntSize.Zero) }
    val shape by rememberUpdatedState(if (state.width > 0) state.width.toFloat() / state.height else 0f)
    fun frame(): Rect {
        val w = min(view.width.toFloat(), view.height * shape)
        return Rect(Offset((view.width - w) / 2, (view.height - w / shape) / 2), Size(w, w / shape))
    }
    LaunchedEffect(view, shape) { if (shape > 0 && view != IntSize.Zero) arrange.setAcross(with(density) { frame().width.toDp().value.toDouble() }) }

    // Each is turned into a picture for the screen once, and dropped when it's gone.
    val drawn = remember { HashMap<Pixels, ImageBitmap?>() }
    val wanted = listOfNotNull(state.room, state.outline?.pixels) + state.layers.map { it.pixels }
    drawn.keys.retainAll(wanted.toSet())
    for (p in wanted) if (p !in drawn) drawn[p] = p.toBitmap()?.asImageBitmap()

    Box(modifier.background(Color(T.bgTertiary)).clipToBounds().onSizeChanged { view = it }, Alignment.Center) {
        Canvas(
            Modifier.fillMaxSize()
                .semantics {
                    contentDescription = "${state.picture?.label ?: "Your room"}. ${state.selected?.let { "$it is picked." } ?: "Nothing is picked."}"
                    val picked = state.things.find { it.selected }?.id
                    // What's picked first: only so many fit in the menu.
                    customActions = if (state.applying) emptyList() else (if (picked == null) emptyList() else listOf("Move left" to (-1 to 0), "Move right" to (1 to 0), "Move further back" to (0 to -1), "Move closer" to (0 to 1))
                        .map { (name, by) -> CustomAccessibilityAction("$name: ${state.selected}") { arrange.nudge(picked, by.first, by.second); true } }) +
                        state.things.filter { !it.selected }.take(24).map { t -> CustomAccessibilityAction("Pick ${t.name}") { arrange.pick(t.id); true } }
                }
                .pointerInput(state.picture?.id) {
                    awaitEachGesture {
                        val down = awaitFirstDown()
                        if (shape == 0f) return@awaitEachGesture
                        fun at(p: Offset, use: (Double, Double) -> Unit) = frame().let { f -> use(((p.x - f.left) / f.width).toDouble(), ((p.y - f.top) / f.height).toDouble()) }
                        down.consume()
                        at(down.position, arrange::touch)
                        while (true) {
                            val change = awaitPointerEvent().changes.find { it.id == down.id } ?: break
                            if (change.isConsumed) { arrange.cancelTouch(); return@awaitEachGesture }
                            if (change.positionChanged()) at(change.position, arrange::move)
                            change.consume()
                            if (!change.pressed) break
                        }
                        arrange.lift()
                    }
                },
        ) {
            val picture = photo ?: return@Canvas
            if (shape == 0f) return@Canvas
            val f = frame()
            clipRect(f.left, f.top, f.right, f.bottom) {
                image(state.room?.let { drawn[it] } ?: picture, f, 0.0, 0.0, 1.0, 1.0)
                state.layers.forEach { l -> layer(l, drawn[l.pixels], f) }
                state.outline?.let { l -> layer(l, drawn[l.pixels], f) }
                if (state.applying) drawRect(Color.White.copy(alpha = 0.28f), f.topLeft, f.size)
            }
            state.ring?.let { ring(it, f.topLeft) }
        }
        if (photo == null) CircularProgressIndicator()
    }
}

private fun DrawScope.layer(l: ArrangeLayer, image: ImageBitmap?, f: Rect) { image?.let { image(it, f, l.left, l.top, l.width, l.height) } }

/** Not rounded to whole pixels: a piece being dragged moves smoothly. */
private fun DrawScope.image(image: ImageBitmap, f: Rect, left: Double, top: Double, width: Double, height: Double) = withTransform({
    translate(f.left + (left * f.width).toFloat(), f.top + (top * f.height).toFloat())
    scale((width * f.width / image.width).toFloat(), (height * f.height / image.height).toFloat(), Offset.Zero)
}) { drawImage(image, dstSize = IntSize(image.width, image.height), filterQuality = FilterQuality.Medium) }

private fun DrawScope.ring(r: ArrangeRing, from: Offset) {
    val accent = Color(0xFF1E6BFF)
    val corner = from + Offset((r.x - r.acrossRadius).dp.toPx(), (r.y - r.downRadius).dp.toPx())
    val size = Size((r.acrossRadius * 2).dp.toPx(), (r.downRadius * 2).dp.toPx())
    drawOval(Color.White.copy(alpha = 0.9f), corner, size, style = Stroke(7.dp.toPx()))
    drawOval(accent, corner, size, style = Stroke(3.dp.toPx()))
    val knob = from + Offset(r.knobX.dp.toPx(), r.knobY.dp.toPx())
    drawCircle(Color.White, 15.5.dp.toPx(), knob)
    drawCircle(accent, 12.5.dp.toPx(), knob)
    // Two small arrowheads: it goes both ways.
    for (way in listOf(-1, 1)) drawPath(
        Path().apply {
            moveTo(knob.x + way * 9.dp.toPx(), knob.y); lineTo(knob.x + way * 3.dp.toPx(), knob.y - 5.dp.toPx()); lineTo(knob.x + way * 3.dp.toPx(), knob.y + 5.dp.toPx()); close()
        }, Color.White,
    )
}
