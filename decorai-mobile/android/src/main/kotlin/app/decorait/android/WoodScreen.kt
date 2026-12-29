package app.decorait.android

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.withSave
import app.decorait.core.PickedBoards
import app.decorait.core.WoodModel
import app.decorait.core.WoodState
import app.decorait.core.design.Tokens as T
import app.decorait.core.image.PlanPen
import app.decorait.core.wood.AlignTo
import app.decorait.core.wood.WoodAxis
import app.decorait.core.wood.CutPlan
import app.decorait.core.wood.Handles
import app.decorait.core.wood.Standing
import app.decorait.core.wood.WoodCatalog

/** The saved woodworking projects, or the one being built. */
@Composable
fun WoodScreen(state: WoodState, wood: WoodModel, onSignIn: () -> Unit) {
    val context = LocalContext.current
    if (state.editing) Bench(state, wood) else SavedBuilds(state, wood, onSignIn)
    state.ask?.let { Ask(it, wood::answer, wood::dismiss) }
    state.file?.let { Ready(it, wood::shared) }
    LaunchedEffect(state.said) { state.said?.let { Toast.makeText(context, it, if (it.length > 40) Toast.LENGTH_LONG else Toast.LENGTH_SHORT).show(); wood.heard() } }
}

@Composable
private fun SavedBuilds(state: WoodState, wood: WoodModel, onSignIn: () -> Unit) {
    LaunchedEffect(state.signedIn) { wood.refresh() }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(T.space4.dp), verticalArrangement = Arrangement.spacedBy(T.space3.dp)) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(T.space3.dp)) {
                Text("Woodworking", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
                if (state.signedIn) {
                    state.working?.let { Wide("Continue “$it”" + if (state.unsaved) " (not saved)" else "", onClick = wood::carryOn) }
                    Wide("New project", primary = state.working == null, onClick = wood::new)
                }
            }
        }
        if (state.saved.isNullOrEmpty()) item {
            if (state.loading) Box(Modifier.fillMaxWidth().padding(T.space6.dp), Alignment.Center) { CircularProgressIndicator() }
            else Column(Modifier.fillMaxWidth().padding(vertical = T.space6.dp), Arrangement.spacedBy(T.space3.dp), Alignment.CenterHorizontally) {
                Text(state.listTitle, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
                Text(state.listText, color = Color(T.textSecondary), textAlign = TextAlign.Center)
                if (!state.signedIn) Wide("Sign in", onClick = onSignIn) else if (state.failed) Wide("Try again", onClick = wood::refresh)
            }
        }
        items(state.saved.orEmpty(), key = { it.id }) { build ->
            val shape = MaterialTheme.shapes.medium
            var menu by remember { mutableStateOf(false) }
            Row(Modifier.fillMaxWidth().clip(shape).background(Color(T.bgSecondary)).border(1.dp, Color(T.borderSubtle), shape).clickable(state.openingId == null, onClickLabel = "Open", role = Role.Button) { wood.open(build.id) }.padding(start = T.space4.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).padding(vertical = T.space3.dp)) {
                    Text(build.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
                    build.line?.let { Text(it, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium) }
                }
                if (state.openingId == build.id) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                Box {
                    IconButton({ menu = true }, Modifier.size(48.dp).semantics { contentDescription = "More for ${build.name}" }) { Text("⋮") }
                    DropdownMenu(menu, { menu = false }) { DropdownMenuItem({ Text("Delete") }, { menu = false; wood.delete(build.id) }) }
                }
            }
        }
    }
}

// ── The editor ──────────────────────────────────────────────────────────────

private enum class Open { Lumber, Cuts, Boards }

@Composable
private fun Bench(state: WoodState, wood: WoodModel) {
    var open by rememberSaveable { mutableStateOf<Open?>(null) }
    BackHandler { if (state.picked != null || state.several) wood.letGo() else wood.close() }
    BoxWithConstraints(Modifier.fillMaxSize().background(Color(T.bgPrimary))) {
        val wide = maxWidth >= WIDE
        Column(Modifier.fillMaxSize()) {
            Bar(state, wood) { open = Open.Boards }
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = T.space3.dp), Arrangement.spacedBy(T.space2.dp)) {
                @Composable fun tool(text: String, on: Boolean, then: () -> Unit) = FilterChip(on, then, { Text(text) }, Modifier.heightIn(min = 48.dp))
                tool("Move arrows", state.handles == Handles.MOVE) { wood.handles(Handles.MOVE) }
                tool("Turn rings", state.handles == Handles.TURN) { wood.handles(Handles.TURN) }
                tool("Pick several", state.several) { wood.several(!state.several) }
                tool("Snap", state.snaps) { wood.snap(!state.snaps) }
            }
            Row(Modifier.weight(1f)) {
                Column(Modifier.weight(1f).fillMaxHeight()) {
                    Workshop(state, wood, Modifier.weight(1f).fillMaxWidth())
                    if (!wide) Box(Modifier.fillMaxWidth().background(Color(T.bgSecondary)).imePadding()) {
                        val picked = state.picked
                        if (picked != null) Picked(picked, wood, Modifier.heightIn(max = 260.dp))
                        else Row(Modifier.padding(horizontal = T.space4.dp, vertical = T.space2.dp), Arrangement.spacedBy(T.space2.dp)) {
                            Box(Modifier.weight(1f)) { Wide("Add a board", primary = state.empty) { open = Open.Lumber } }
                            if (!state.empty) Box(Modifier.weight(1f)) { Wide("Cut list", primary = false) { open = Open.Cuts } }
                        }
                    }
                }
                if (wide) Column(Modifier.width(340.dp).fillMaxHeight().background(Color(T.bgSecondary))) {
                    state.picked?.let { Picked(it, wood, Modifier.weight(1f, fill = false)); HorizontalDivider() }
                    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(T.space4.dp), Arrangement.spacedBy(T.space3.dp)) {
                        Shelf(wood) {}
                        HorizontalDivider()
                        CutList(state, wood)
                    }
                }
            }
        }
        state.busy?.let { Busy(it, Modifier.align(Alignment.Center)) }
    }
    when (open) {
        Open.Lumber -> Sheet({ open = null }) { Shelf(wood) { open = null } }
        Open.Cuts -> Sheet({ open = null }) { CutList(state, wood) }
        Open.Boards -> Sheet({ open = null }) { Boards(state, wood) }
        null -> Unit
    }
    state.cutPlan?.let { plan -> Sheet(wood::closeCuts) { CutPlans(state, plan, wood) } }
}

@Composable
private fun Bar(state: WoodState, wood: WoodModel, onBoards: () -> Unit) =
    Row(Modifier.fillMaxWidth().padding(horizontal = T.space1.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(wood::close, Modifier.size(48.dp).semantics { contentDescription = "Back to your projects" }) { Text("←", style = MaterialTheme.typography.titleLarge) }
        Text(state.title + if (state.unsaved) " •" else "", Modifier.weight(1f).clickable(onClickLabel = "Rename", onClick = wood::rename).padding(vertical = T.space3.dp).semantics { heading(); contentDescription = state.title + if (state.unsaved) ", not saved" else "" }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
        IconButton(wood::undo, Modifier.size(48.dp).semantics { contentDescription = "Undo" }, state.canUndo) { Text("↶", style = MaterialTheme.typography.titleLarge) }
        IconButton(wood::redo, Modifier.size(48.dp).semantics { contentDescription = "Redo" }, state.canRedo) { Text("↷", style = MaterialTheme.typography.titleLarge) }
        TextButton(wood::save, enabled = !state.empty && state.busy == null) { Text("Save") }
        var menu by remember { mutableStateOf(false) }
        Box {
            IconButton({ menu = true }, Modifier.size(48.dp).semantics { contentDescription = "More" }) { Text("⋮", style = MaterialTheme.typography.titleLarge) }
            DropdownMenu(menu, { menu = false }) {
                @Composable fun choice(text: String, enabled: Boolean = true, then: () -> Unit) = DropdownMenuItem({ Text(text) }, { menu = false; then() }, enabled = enabled)
                choice("Optimize cuts", !state.empty, wood::openCuts)
                choice("Export cut list (CSV)", !state.empty, wood::exportCsv)
                choice("Export picture (PNG)", !state.empty, wood::exportPng)
                HorizontalDivider()
                choice("Pick from a list", !state.empty, onBoards)
                choice("Select all", !state.empty, wood::pickAll)
                choice("Paste", state.canPaste, wood::paste)
                choice("Rename", then = wood::rename)
                choice("Clear", !state.empty, wood::clearAll)
            }
        }
    }

@Composable
private fun Workshop(state: WoodState, wood: WoodModel, modifier: Modifier) {
    val density = LocalDensity.current
    val pen = remember { PlanPen() }
    Box(modifier.clipToBounds().onSizeChanged { with(density) { wood.size(it.width.toDp().value.toDouble(), it.height.toDp().value.toDouble()) } }) {
        AndroidView(::WorkshopView, Modifier.fillMaxSize()) { it.view = state.view }
        Canvas(Modifier.fillMaxSize().semantics { contentDescription = state.described }.fingers(wood::press, wood::moveTo, wood::lift, wood::takeBack) { by, _, _, dx, dy -> wood.pinch(by, dx, dy) }) {
            drawIntoCanvas { c -> c.nativeCanvas.withSave { scale(density.density, density.density); pen.draw(this, state.over) { null } } }
        }
        Text(state.hint, Modifier.align(Alignment.TopStart).padding(T.space2.dp).background(Color.White.copy(alpha = 0.85f), MaterialTheme.shapes.small).padding(horizontal = T.space2.dp, vertical = T.space1.dp), color = Color(T.textSecondary), style = MaterialTheme.typography.bodySmall)
        Row(Modifier.align(Alignment.BottomEnd).padding(T.space2.dp).clip(MaterialTheme.shapes.medium).background(Color.White.copy(alpha = 0.92f)).border(1.dp, Color(T.borderSubtle), MaterialTheme.shapes.medium), verticalAlignment = Alignment.CenterVertically) {
            IconButton(wood::zoomOut, Modifier.size(48.dp).semantics { contentDescription = "Zoom out" }) { Text("−", style = MaterialTheme.typography.titleLarge) }
            IconButton(wood::zoomIn, Modifier.size(48.dp).semantics { contentDescription = "Zoom in" }) { Text("+", style = MaterialTheme.typography.titleLarge) }
            TextButton(wood::resetView) { Text("Reset view") }
        }
    }
}

/** What's picked, its numbers, and what can be done with it. */
@Composable
private fun Picked(part: PickedBoards, wood: WoodModel, modifier: Modifier) = Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = T.space4.dp, vertical = T.space2.dp), Arrangement.spacedBy(T.space1.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(part.title, Modifier.weight(1f).semantics { heading(); liveRegion = LiveRegionMode.Polite }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
        TextButton(wood::letGo) { Text("Done") }
    }
    if (part.one) {
        Three(part.length, part.width, part.thickness, "Length (in)", "Width (in)", "Thick (in)", wood::resize)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) { Standing.entries.forEach { FilterChip(part.standing == it, { wood.stand(it) }, { Text(it.label) }) } }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space1.dp)) {
        @Composable fun act(text: String, description: String = text, red: Boolean = false, then: () -> Unit) =
            TextButton(then, Modifier.heightIn(min = 48.dp).semantics { contentDescription = description }) { Text(text, color = if (red) Color(T.statusError) else MaterialTheme.colorScheme.primary) }
        act("↺ 90°", "Turn 90 degrees left") { wood.turn(90.0, WoodAxis.Y) }
        act("↻ 90°", "Turn 90 degrees right") { wood.turn(-90.0, WoodAxis.Y) }
        act("Duplicate", then = wood::duplicate)
        act("Copy", then = wood::copy)
        act("Put on floor", then = wood::ground)
        act("Delete", red = true, then = wood::deletePicked)
    }
    if (part.one) {
        Label("Position (in)")
        Three(part.x, part.y, part.z, "X", "Y (up)", "Z", wood::place)
        Label("Rotation (°)")
        Three(part.turnX, part.turnY, part.turnZ, "X", "Y", "Z", wood::angle)
    } else {
        Label("Line up")
        for (axis in listOf(WoodAxis.X, WoodAxis.Z, WoodAxis.Y)) Row(horizontalArrangement = Arrangement.spacedBy(T.space1.dp)) {
            val names = when (axis) { WoodAxis.X -> listOf("Left", "Center", "Right"); WoodAxis.Z -> listOf("Back", "Center", "Front"); WoodAxis.Y -> listOf("Bottom", "Middle", "Top") }
            for ((to, name) in AlignTo.entries.zip(names)) TextButton({ wood.align(axis, to) }, Modifier.weight(1f).semantics { contentDescription = "Line up: $name, ${axis.name}" }) { Text(name, maxLines = 1) }
            TextButton({ wood.spread(axis) }, Modifier.weight(1f).semantics { contentDescription = "Even gaps along ${axis.name}" }, enabled = part.count > 2) { Text("Even", maxLines = 1) }
        }
    }
    var count by rememberSaveable { mutableStateOf("3") }
    var spacing by rememberSaveable { mutableStateOf("6") }
    var axis by rememberSaveable { mutableStateOf(WoodAxis.X) }
    Label("Copies in a row")
    Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp), verticalAlignment = Alignment.CenterVertically) {
        Number("In all", count, { count = it }) {}
        Number("Spacing (in)", spacing, { spacing = it }) {}
        for (a in listOf(WoodAxis.X, WoodAxis.Z)) FilterChip(axis == a, { axis = a }, { Text(a.name) }, Modifier.semantics { contentDescription = "Along ${a.name}" })
    }
    Wide("Make copies", primary = false) { wood.repeat(count, spacing, axis) }
}

@Composable
private fun Label(text: String) = Text(text, Modifier.padding(top = T.space2.dp).semantics { heading() }, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)

@Composable
private fun Three(a: String?, b: String?, c: String?, first: String, second: String, third: String, send: (String?, String?, String?) -> Unit) = Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
    var x by remember(a) { mutableStateOf(a.orEmpty()) }
    var y by remember(b) { mutableStateOf(b.orEmpty()) }
    var z by remember(c) { mutableStateOf(c.orEmpty()) }
    Number(first, x, { x = it }) { send(x, null, null) }
    Number(second, y, { y = it }) { send(null, y, null) }
    Number(third, z, { z = it }) { send(null, null, z) }
}

/** What a store sells. */
@Composable
private fun Shelf(wood: WoodModel, onAdded: () -> Unit) {
    var kind by rememberSaveable { mutableStateOf(WoodCatalog.kinds.first().id) }
    Text("Board library", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    Wide("Plain board, 24 × 6 × 0.75″", primary = false) { wood.add(null); onAdded() }
    Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(T.space2.dp)) { WoodCatalog.kinds.forEach { FilterChip(kind == it.id, { kind = it.id }, { Text(it.name) }) } }
    Column {
        wood.lumber(kind).forEach { type ->
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClickLabel = "Add", role = Role.Button) { wood.add(type); onAdded() }.padding(vertical = T.space2.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(type.name, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                Text(type.size, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
            }
            HorizontalDivider(color = Color(T.borderSubtle))
        }
    }
}

@Composable
private fun CutList(state: WoodState, wood: WoodModel) {
    Text("Cut list", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    if (state.empty) return Text("No boards yet. Each one’s cut size and board feet show up here.", color = Color(T.textSecondary))
    @Composable fun line(count: String, size: String, feet: String, bold: Boolean) = Row(Modifier.fillMaxWidth().padding(vertical = T.space2.dp).semantics(mergeDescendants = true) {}) {
        val weight = if (bold) FontWeight.SemiBold else null
        Text(count, Modifier.width(48.dp), fontWeight = weight)
        Text(size, Modifier.weight(1f), fontWeight = weight)
        Text(feet, fontWeight = weight)
    }
    Column {
        line("Qty", "L × W × T (in)", "Bd ft", true)
        state.cuts.forEach { HorizontalDivider(color = Color(T.borderSubtle)); line("${it.count}", it.size, it.feet, false) }
        HorizontalDivider()
        line("", "Total board feet", state.feet, true)
    }
    Wide("Optimize cuts", onClick = wood::openCuts)
    TextButton(wood::exportCsv) { Text("Export as CSV") }
}

@Composable
private fun CutPlans(state: WoodState, plan: CutPlan, wood: WoodModel) {
    var kerf by remember(state.kerf) { mutableStateOf(state.kerf) }
    var stock by remember(state.stock) { mutableStateOf(state.stock) }
    val send = { wood.cut(kerf, stock) }
    Text("Cut optimization", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
    Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
        Number("Saw kerf (in)", kerf, { kerf = it }, onDone = send)
        Number("Other stock (in)", stock, { stock = it }, onDone = send)
    }
    Row {
        for ((number, what) in listOf("${plan.pieces}" to "stock pieces", "${plan.groups.size}" to if (plan.groups.size == 1) "profile" else "profiles", plan.waste to "offcut waste")) Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, horizontalAlignment = Alignment.CenterHorizontally) {
            Text(number, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleLarge)
            Text(what, color = Color(T.textSecondary), style = MaterialTheme.typography.bodySmall)
        }
    }
    plan.warnings.forEach { Text(it, color = Color(T.statusError)) }
    plan.groups.forEach { group ->
        Column(verticalArrangement = Arrangement.spacedBy(T.space1.dp)) {
            Row { Text(group.name, Modifier.weight(1f).semantics { heading() }, fontWeight = FontWeight.SemiBold); Text(group.line, color = Color(T.textSecondary)) }
            for ((parts, said) in group.lengths.zip(group.said)) {
                Row(Modifier.fillMaxWidth().height(32.dp).clip(MaterialTheme.shapes.small).background(Color(T.textSecondary)).semantics(mergeDescendants = true) { contentDescription = said }) {
                    val rest = 1 - parts.sumOf { it.gap + it.share }
                    parts.forEach { part ->
                        if (part.gap > 0) Spacer(Modifier.weight(part.gap.toFloat()))
                        Box(Modifier.weight(part.share.toFloat().coerceAtLeast(0.0001f)).fillMaxHeight().background(Color(if (part.piece) CUT else T.bgTertiary)), Alignment.Center) {
                            if (part.share > 0.1) Text(part.inches, color = Color(T.textPrimary), maxLines = 1, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    if (rest > 1e-4) Spacer(Modifier.weight(rest.toFloat()))
                }
            }
        }
    }
}

/** For picking a board that's hard to tap, or without seeing it. */
@Composable
private fun Boards(state: WoodState, wood: WoodModel) {
    Text("Boards", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
    Column {
        state.boards.forEach { board ->
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Checkbox) { wood.pick(board.id) }.semantics { selected = board.picked }, verticalAlignment = Alignment.CenterVertically) {
                Text(board.name, Modifier.weight(1f))
                if (board.picked) Text("✓", color = MaterialTheme.colorScheme.primary)
            }
            HorizontalDivider(color = Color(T.borderSubtle))
        }
    }
}

private const val CUT = 0xFFD4A574
