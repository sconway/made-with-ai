package app.decorait.android

import android.content.ActivityNotFoundException
import android.content.Context
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberSliderState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.core.graphics.toColorInt
import app.decorait.core.Approach
import app.decorait.core.AreaModel
import app.decorait.core.ArrangeModel
import app.decorait.core.ArrangeState
import app.decorait.core.AreaState
import app.decorait.core.FengShuiModel
import app.decorait.core.FengShuiState
import app.decorait.core.Picture
import app.decorait.core.RedesignModel
import app.decorait.core.RedesignState
import app.decorait.core.RedesignStep
import app.decorait.core.ShareModel
import app.decorait.core.ShopModel
import app.decorait.core.ShopState
import app.decorait.core.design.Catalog
import app.decorait.core.design.DesignStyle
import app.decorait.core.design.Palettes
import app.decorait.core.design.StylePhoto
import app.decorait.core.design.Tokens as T
import java.io.File
import java.io.IOException
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun DesignScreen(state: RedesignState, redesign: RedesignModel, share: ShareModel, area: AreaState, areas: AreaModel, arrange: ArrangeState, arranger: ArrangeModel, shop: ShopState, shopping: ShopModel, feng: FengShuiState, fengShui: FengShuiModel, premiumLeft: Int, onSignIn: () -> Unit) {
    BackHandler(state.step != RedesignStep.HOME) { redesign.back() }
    if (arrange.open) return ArrangeScreen(arrange, arranger)
    if (area.open) return AreaScreen(area, areas, state, redesign, premiumLeft, onSignIn)
    when (state.step) {
        RedesignStep.HOME -> Home(state, redesign)
        RedesignStep.OPTIONS -> Options(state, redesign, fengShui, premiumLeft, onSignIn)
        RedesignStep.QUICK_EDIT -> QuickEdit(state, redesign, areas, premiumLeft, onSignIn)
        RedesignStep.RESULT -> Result(state, redesign, areas, arrange, arranger, shop, shopping, feng, fengShui, share, premiumLeft, onSignIn)
    }
}

@Composable
internal fun Page(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) =
    Box(modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()), Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(T.space4.dp), verticalArrangement = Arrangement.spacedBy(T.space3.dp), content = content)
    }

// ── The photo ───────────────────────────────────────────────────────────────

private fun cameraFile(context: Context) = File(context.cacheDir, "camera/room.jpg")

@Composable
private fun Home(state: RedesignState, redesign: RedesignModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var asking by rememberSaveable { mutableStateOf<String?>(null) }

    fun open(read: () -> ByteArray?) {
        redesign.openingPhoto()
        scope.launch {
            val bytes = withContext(Dispatchers.IO) { try { read() } catch (_: IOException) { null } catch (_: SecurityException) { null } }
            if (bytes == null) redesign.photoFailed() else redesign.choosePhoto(bytes)
        }
    }
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { uri: Uri? ->
        if (uri != null) open { context.contentResolver.openInputStream(uri)?.use { it.readBytes() } }
    }
    val camera = rememberLauncherForActivityResult(TakePicture()) { taken ->
        if (taken) open { cameraFile(context).run { readBytes().also { delete() } } }
    }
    fun start(source: String) = try {
        if (source.startsWith(SAMPLE)) open { context.assets.open("samples/${source.removePrefix(SAMPLE)}").use { it.readBytes() } }
        else if (source == CAMERA) {
            val file = cameraFile(context).apply { parentFile?.mkdirs() }
            camera.launch(FileProvider.getUriForFile(context, "${context.packageName}.files", file))
        } else {
            picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly))
        }
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(context, "There’s no app on this phone for that.", Toast.LENGTH_LONG).show()
    }
    fun ask(source: String) { if (state.unsaved == 0) start(source) else asking = source }

    Page {
        Text(
            buildAnnotatedString {
                append("Redesign your room ")
                withStyle(SpanStyle(fontStyle = FontStyle.Italic, color = Color(T.textAccent))) { append("from one photo") }
            },
            Modifier.padding(top = T.space4.dp).semantics { heading() }, style = MaterialTheme.typography.displaySmall,
        )
        Text("Pick a style and see your own room in it, furnished and finished, before you buy a thing.", color = Color(T.textSecondary))
        val free = !state.busy
        Wide("Take a photo", free) { ask(CAMERA) }
        Wide(if (state.openingPhoto) "Opening your photo…" else "Choose a photo", free, primary = false) { ask(PICKER) }
        Problem(state.error)
        LastDesign(state, redesign)
        Example()
        Text("No photo? Start with one of ours", Modifier.padding(top = T.space3.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(T.space3.dp)) {
            Catalog.sampleRooms.forEach { room ->
                val shape = MaterialTheme.shapes.medium
                Column(
                    Modifier.width(160.dp).clip(shape).border(1.dp, Color(T.borderSubtle), shape).clickable(free, role = Role.Button) { ask(SAMPLE + room.file) }
                        .clearAndSetSemantics { contentDescription = room.spoken; role = Role.Button; if (free) onClick { ask(SAMPLE + room.file); true } else disabled() },
                ) {
                    Picture(sampleRoom(room.file), null, Modifier.fillMaxWidth().aspectRatio(3f / 2).background(Color(T.bgTertiary)), 480)
                    Column(Modifier.padding(T.space3.dp)) {
                        Text(room.kind, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
                        Text(room.name, style = MaterialTheme.typography.titleMedium)
                    }
                }
            }
        }
    }

    asking?.let { source ->
        AlertDialog(
            onDismissRequest = { asking = null },
            title = { Text("Start with a new photo?") },
            text = { Text(state.unsavedWarning) },
            confirmButton = { TextButton({ asking = null; start(source) }) { Text("New photo") } },
            dismissButton = { TextButton({ asking = null }) { Text("Keep my last room") } },
        )
    }
}

/** What to expect. Two pictures and no divider: they don't line up. */
@Composable
private fun Example() = BoxWithConstraints(Modifier.padding(top = T.space3.dp)) {
    val example = Catalog.example
    // With room to spare the after takes most of it: it's the point.
    val wide = maxWidth >= 560.dp
    Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp), verticalAlignment = Alignment.Bottom) {
        ExamplePicture(example.before, example.beforeAlt, "Before", null, Modifier.weight(1f))
        ExamplePicture(example.after, example.afterAlt, "After", example.style, Modifier.weight(if (wide) 2f else 1f))
    }
}

@Composable
private fun ExamplePicture(file: String, description: String, kicker: String, style: String?, modifier: Modifier) = Box(modifier.aspectRatio(3f / 2).clip(MaterialTheme.shapes.large).background(Color(T.bgTertiary))) {
    Picture(sampleRoom(file), description, Modifier.fillMaxSize(), 1000)
    Column(
        Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, SHADE)))
            .padding(start = T.space3.dp, end = T.space3.dp, top = T.space6.dp, bottom = T.space3.dp).clearAndSetSemantics { },
    ) {
        Text(kicker.uppercase(Locale.ROOT), color = Color.White, style = MaterialTheme.typography.labelSmall)
        style?.let { Text(it, color = Color.White, fontStyle = FontStyle.Italic, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.headlineSmall) }
    }
}

/** Under words on a photo. */
private val SHADE = Color(0xB814120F)

@Composable
private fun LastDesign(state: RedesignState, redesign: RedesignModel) {
    state.photo?.let { photo ->
        val shape = MaterialTheme.shapes.medium
        Row(
            Modifier.fillMaxWidth().clip(shape).border(1.dp, Color(T.borderPrimary), shape).clickable(onClick = redesign::resume).padding(T.space3.dp),
            Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically,
        ) {
            Picture((state.shown ?: photo).path, null, Modifier.size(80.dp, 60.dp).clip(MaterialTheme.shapes.small), 320)
            Column {
                Text("Continue your last design", style = MaterialTheme.typography.titleMedium)
                state.roomName?.takeIf { state.versions.isNotEmpty() }?.let { Text(it) }
                val n = state.versions.size
                Text(if (state.generating) "Making a new version…" else if (n == 0) "No versions yet" else if (n == 1) "1 version" else "$n versions", color = Color(T.textSecondary))
            }
        }
    }
}

private const val CAMERA = "camera"
private const val PICKER = "picker"
/** And then its file. */
private const val SAMPLE = "sample:"

// ── The options ─────────────────────────────────────────────────────────────

@Composable
private fun Options(state: RedesignState, redesign: RedesignModel, fengShui: FengShuiModel, premiumLeft: Int, onSignIn: () -> Unit) = Column {
    var all by rememberSaveable { mutableStateOf(false) }
    Page(Modifier.weight(1f)) {
        TextButton({ redesign.back() }) { Text("Back") }
        Picture(state.photo?.path, "Your room", Modifier.fillMaxWidth().aspectRatio(4f / 3).clip(MaterialTheme.shapes.large).background(Color(T.bgTertiary)))
        if (state.versions.isNotEmpty() || state.generating) Wide("Back to your designs", primary = false, onClick = redesign::showResult)
        Wide("Feng Shui Analysis", !state.generating, primary = false, onClick = fengShui::open)
        Wide("Quick Edit", !state.generating, primary = false, onClick = redesign::openQuickEdit)
        Text("Change one thing and keep the rest of your room as it is.", color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)

        if (!state.roomEmpty) {
            Heading("What should we do?")
            Approach.entries.forEach { a ->
                Choice(state.approach == a, { redesign.pickApproach(a) }, Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(T.space3.dp)) {
                        Text(a.title, style = MaterialTheme.typography.titleMedium)
                        Text(a.detail, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
        Heading("Style")
        Text("Pick the look you’re after, or match a photo of a room you like. Leave it and your room keeps its own.", color = Color(T.textSecondary))
        if (all) {
            Catalog.styleGroups.forEach { group ->
                Text(group.name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
                Styles(Catalog.styles.filter { it.group == group.id }, state, redesign)
            }
            Text("From a photo", style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
            Styles(emptyList(), state, redesign, photo = true)
        } else {
            Styles(Catalog.styles.filter { it.popular || it.id == state.styleId }, state, redesign, photo = true)
            Wide("Show all ${Catalog.styles.size} styles", primary = false) { all = true }
        }
        Section("Colors", state.paletteSummary) { Colors(state, redesign) }
        if (state.showsItems) Section("Items", state.itemsSummary) { Items(state, redesign) }
        Premium(state.premium, redesign::setPremium, state.signedIn, premiumLeft)
    }
    Box(Modifier.fillMaxWidth().background(Color(T.bgSecondary)).padding(T.space4.dp), Alignment.Center) {
        Column(Modifier.widthIn(max = 720.dp), verticalArrangement = Arrangement.spacedBy(T.space2.dp)) {
            Problem(state.error)
            if (state.signedIn) Wide(if (state.generating) "Making your design…" else "Generate design", !state.generating, onClick = redesign::generate)
            else Wide("Sign in to generate", onClick = onSignIn)
        }
    }
}

@Composable
private fun Styles(styles: List<DesignStyle>, state: RedesignState, redesign: RedesignModel, /** With a photo to match at the end. */ photo: Boolean = false) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        redesign.openingStylePhoto()
        scope.launch {
            val bytes = withContext(Dispatchers.IO) { try { context.contentResolver.openInputStream(uri)?.use { it.readBytes() } } catch (_: IOException) { null } catch (_: SecurityException) { null } }
            if (bytes == null) redesign.stylePhotoFailed() else redesign.chooseStylePhoto(bytes)
        }
    }
    fun pick() = try { picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) } catch (_: ActivityNotFoundException) {
        Toast.makeText(context, "There’s no app on this phone for that.", Toast.LENGTH_LONG).show()
    }
    Tiles<DesignStyle?>(if (photo) styles + null else styles) { style ->
        if (style != null) PhotoTile(style.name, stylePicture(style.id), state.styleId == style.id) { redesign.pickStyle(style.id) }
        else if (state.stylePhoto != null) PhotoTile(Catalog.STYLE_PHOTO_NAME, state.stylePhoto, state.matchesPhoto) { redesign.pickStyle(StylePhoto.ID) }
        else Column(
            Modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium).background(Color(T.bgSecondary)).border(1.dp, Color(T.borderPrimary), MaterialTheme.shapes.medium)
                .clickable(!state.openingStylePhoto, role = Role.Button, onClick = ::pick),
        ) {
            Box(Modifier.fillMaxWidth().aspectRatio(TILE).background(Color(T.bgTertiary)), Alignment.Center) { Icon(painterResource(R.drawable.ic_add_photo), null, tint = Color(T.textSecondary)) }
            Text(if (state.openingStylePhoto) "Opening it…" else "Match a photo", Modifier.padding(T.space3.dp))
        }
    }
    if (!photo) return
    Problem(state.stylePhotoProblem)
    if (state.matchesPhoto) Wide(if (state.openingStylePhoto) "Opening your photo…" else "Match a different photo", !state.openingStylePhoto, primary = false, onClick = ::pick)
}

@Composable
private fun <E> Tiles(all: List<E>, tile: @Composable (E) -> Unit) = BoxWithConstraints {
    val across = ((maxWidth + T.space3.dp) / (150 + T.space3).dp).toInt().coerceAtLeast(2)
    Column(verticalArrangement = Arrangement.spacedBy(T.space3.dp)) {
        all.chunked(across).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(T.space3.dp)) {
                row.forEach { Box(Modifier.weight(1f)) { tile(it) } }
                repeat(across - row.size) { Box(Modifier.weight(1f)) }
            }
        }
    }
}

/** The sample room in a style. */
@Composable
private fun PhotoTile(name: String, picture: String?, chosen: Boolean, onClick: () -> Unit) = Choice(chosen, onClick, Modifier.fillMaxWidth()) {
    Column {
        Picture(picture, null, Modifier.fillMaxWidth().aspectRatio(TILE).background(Color(T.bgTertiary)), 480)
        Text(name, Modifier.padding(T.space3.dp))
    }
}

private const val TILE = 4f / 3

@Composable
private fun SwatchTile(name: String, swatches: List<String>, chosen: Boolean, onClick: () -> Unit) = Choice(chosen, onClick, Modifier.fillMaxWidth()) {
    Column {
        Row(Modifier.fillMaxWidth().height(56.dp)) {
            swatches.forEach { Box(Modifier.weight(1f).fillMaxHeight().background(Color(it.toColorInt()))) }
        }
        Text(name, Modifier.padding(T.space3.dp))
    }
}

/** Optional choices, closed until asked for. What's chosen shows either way. */
@Composable
private fun Section(title: String, value: String, content: @Composable () -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().padding(top = T.space2.dp).heightIn(min = 48.dp)
            .clickable(onClickLabel = if (open) "Close" else "Open", role = Role.Button) { open = !open }
            .semantics { stateDescription = if (open) "Open" else "Closed" },
        Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically,
    ) {
        Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
        Text(value, Modifier.weight(1f), color = Color(T.textSecondary), textAlign = TextAlign.End, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(if (open) "▴" else "▾", Modifier.clearAndSetSemantics { }, color = Color(T.textSecondary))
    }
    if (open) content()
}

@Composable
private fun Colors(state: RedesignState, redesign: RedesignModel) {
    Text("Optional. Used for furniture, fabrics and decor. Walls and floors stay as they are.", color = Color(T.textSecondary))
    Tiles(state.paletteTiles) { SwatchTile(it.name, it.swatches, state.paletteId == it.id) { redesign.pickPalette(it.id) } }
    if (!state.picksColors) return
    var editing by rememberSaveable { mutableStateOf<Int?>(null) }
    state.customColors.forEachIndexed { i, color ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f).heightIn(min = 48.dp).clickable(onClickLabel = "Change color ${i + 1}", role = Role.Button) { editing = i },
                Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically,
            ) {
                Swatch(color.hex, Modifier.size(40.dp))
                Text(color.name)
            }
            if (state.customColors.size > 1) TextButton({ redesign.removeColor(i) }, Modifier.semantics { contentDescription = "Remove ${color.name}" }) { Text("Remove") }
        }
    }
    if (state.canAddColor) Wide("Add a color", primary = false, onClick = redesign::addColor)
    editing?.let { i -> state.customHexes.getOrNull(i)?.let { hex -> ColorDialog(hex, { editing = null }) { redesign.setColor(i, it); editing = null } } }
}

@Composable
internal fun Swatch(hex: String, modifier: Modifier) =
    Box(modifier.clip(MaterialTheme.shapes.small).background(Color(hex.toColorInt())).border(1.dp, Color(T.borderPrimary), MaterialTheme.shapes.small))

/** Android has no color picker of its own. */
@Composable
internal fun ColorDialog(start: String, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    val hsv = remember { FloatArray(3).also { AndroidColor.colorToHSV(start.toColorInt(), it) } }
    var hue by rememberSaveable { mutableFloatStateOf(hsv[0]) }
    var strength by rememberSaveable { mutableFloatStateOf(hsv[1]) }
    var light by rememberSaveable { mutableFloatStateOf(hsv[2]) }
    fun at(h: Float, s: Float, v: Float) = AndroidColor.HSVToColor(floatArrayOf(h, s, v))
    val hex = "#%06x".format(Locale.ROOT, at(hue, strength, light) and 0xFFFFFF)
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Pick a color") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(T.space2.dp)) {
                Swatch(hex, Modifier.fillMaxWidth().height(56.dp))
                Text(Palettes.nameForHex(hex).orEmpty(), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.titleMedium)
                Channel("Color", hue, 360f, List(13) { Color(at(it * 30f, 1f, 1f)) }) { hue = it }
                Channel("Strength", strength, 1f, listOf(Color(at(hue, 0f, light)), Color(at(hue, 1f, light)))) { strength = it }
                Channel("Brightness", light, 1f, listOf(Color.Black, Color(at(hue, strength, 1f)))) { light = it }
            }
        },
        confirmButton = { TextButton({ onPick(hex) }) { Text("Use this color") } },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun Channel(name: String, value: Float, max: Float, colors: List<Color>, onChange: (Float) -> Unit) {
    Text(name, Modifier.clearAndSetSemantics { }, style = MaterialTheme.typography.bodyMedium)
    val slider = rememberSliderState(value, 0, 0f..max)
    Slider(
        slider, { slider.value = it; onChange(it) }, Modifier.semantics { contentDescription = name },
        track = { Box(Modifier.fillMaxWidth().height(16.dp).clip(MaterialTheme.shapes.small).background(Brush.horizontalGradient(colors))) },
    )
}

@Composable
private fun Items(state: RedesignState, redesign: RedesignModel) {
    Text(state.itemsHint, color = Color(T.textSecondary))
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
        Catalog.roomItems.forEach { item ->
            val chosen = item.id in state.items
            FilterChip(chosen, { redesign.toggleItem(item.id) }, { Text(if (chosen) "✓ ${item.name}" else item.name) }, Modifier.semantics { contentDescription = item.name })
        }
    }
}

@Composable
internal fun Premium(on: Boolean, onChange: (Boolean) -> Unit, signedIn: Boolean, left: Int) {
    val buy = LocalBuyPremium.current?.takeIf { signedIn && left == 0 && !on }
    val enabled = left > 0 || on || buy != null
    Row(
        Modifier.fillMaxWidth().toggleable(on, enabled, Role.Switch) { if (buy != null) buy { onChange(true) } else onChange(it) }.padding(vertical = T.space3.dp),
        Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Use premium model", style = MaterialTheme.typography.titleMedium)
            Text(
                "Higher fidelity." + if (!signedIn) "" else " You have ${if (left > 0) left else "none"} left." + if (buy == null) "" else " Tap to get more.",
                color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium,
            )
        }
        Switch(on, null, enabled = enabled)
    }
}

@Composable
private fun Choice(chosen: Boolean, onClick: () -> Unit, modifier: Modifier, content: @Composable () -> Unit) {
    val shape = MaterialTheme.shapes.medium
    Box(
        modifier.clip(shape).background(Color(if (chosen) T.accentPrimarySubtle else T.bgSecondary))
            .border(if (chosen) 2.dp else 1.dp, Color(if (chosen) T.accentPrimary else T.borderSubtle), shape)
            .selectable(chosen, role = Role.RadioButton, onClick = onClick),
    ) { content() }
}

// ── Quick Edit ──────────────────────────────────────────────────────────────

/** One change to the photo as it is: nothing else to choose. */
@Composable
private fun QuickEdit(state: RedesignState, redesign: RedesignModel, areas: AreaModel, premiumLeft: Int, onSignIn: () -> Unit) = Column(Modifier.imePadding()) { // the button stays above the keyboard
    val focus = LocalFocusManager.current
    Page(Modifier.weight(1f)) {
        TextButton({ redesign.back() }) { Text("Back") }
        Text("Quick edit", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
        Text("Change one thing, or the whole room. Everything else stays as it is.", color = Color(T.textSecondary))
        WholePicture(state.photo?.path, "Your room", Modifier.clip(MaterialTheme.shapes.large).clickable(onClickLabel = "Pick one thing in it", onClick = areas::open))
        Wide("Tap or brush one thing", !state.busy, primary = false, onClick = areas::open)
        Text("Remove it, change it or paint it. Or describe a change to the room:", color = Color(T.textSecondary))
        WordsBox(state.quickEdit, { redesign.state.value.quickEdit }, redesign::setQuickEdit, "Describe a change", "e.g. paint the walls sage green")
        Premium(state.quickEditPremium, redesign::setQuickEditPremium, state.signedIn, premiumLeft)
    }
    Box(Modifier.fillMaxWidth().background(Color(T.bgSecondary)).padding(T.space4.dp), Alignment.Center) {
        Column(Modifier.widthIn(max = 720.dp), verticalArrangement = Arrangement.spacedBy(T.space2.dp)) {
            Problem(state.error)
            if (state.signedIn) Wide(state.quickEditLabel, state.canApplyQuickEdit) { focus.clearFocus(); redesign.applyQuickEdit() }
            else Wide("Sign in to apply", onClick = onSignIn)
        }
    }
}

/**
 * What to change, in words. The box keeps its own copy: typing can outrun the
 * shared state ([words]). What the core has now ([live]) wins when it changes it.
 */
@Composable
internal fun WordsBox(
    words: String, live: () -> String, onType: (String) -> Unit, label: String, hint: String, modifier: Modifier = Modifier.fillMaxWidth(),
    lines: Int = 3, enabled: Boolean = true, keyboard: KeyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), onDone: (() -> Unit)? = null,
) {
    var text by rememberSaveable { mutableStateOf(words) }
    LaunchedEffect(words) { live().let { if (it != text) text = it } }
    OutlinedTextField(
        text, { onType(it); text = live() }, modifier.semantics { contentDescription = label }, enabled,
        placeholder = { Text(hint) }, minLines = lines, singleLine = lines == 1, keyboardOptions = keyboard, keyboardActions = KeyboardActions { onDone?.invoke() },
    )
}

// ── The result ──────────────────────────────────────────────────────────────

@Composable
private fun Result(state: RedesignState, redesign: RedesignModel, areas: AreaModel, arrange: ArrangeState, arranger: ArrangeModel, shop: ShopState, shopping: ShopModel, feng: FengShuiState, fengShui: FengShuiModel, share: ShareModel, premiumLeft: Int, onSignIn: () -> Unit) = Page {
    TextButton({ redesign.back() }) { Text("Back") }
    val shown = state.shown
    val before = state.before
    val name = state.roomName
    if (name != null) RoomTitle(name, redesign) else Text(
        buildAnnotatedString {
            append("Your ")
            withStyle(SpanStyle(fontStyle = FontStyle.Italic, color = Color(T.textAccent))) { append("design") }
        },
        Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall,
    )
    if (state.generating) {
        Box(Modifier.fillMaxWidth().aspectRatio(4f / 3).clip(MaterialTheme.shapes.large).background(Color(T.bgTertiary)), Alignment.Center) {
            Picture((state.makingFrom ?: state.photo)?.path, null, Modifier.fillMaxSize())
            Box(Modifier.fillMaxSize().background(Color(T.surfaceOverlay)))
            Column(Modifier.padding(T.space4.dp).semantics { liveRegion = LiveRegionMode.Polite }, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(T.space3.dp)) {
                CircularProgressIndicator(color = Color.White)
                Text(state.makingTitle, color = Color.White, style = MaterialTheme.typography.titleMedium)
                Text("You can leave the app. It keeps going.", color = Color.White)
            }
        }
    } else if (shown != null && before != null) {
        Text("Drag the divider to compare.", color = Color(T.textSecondary))
        Compare(before.path, shown.path, "${before.label} on the left, ${shown.label} on the right", Modifier.clip(MaterialTheme.shapes.large)) { picture, divider ->
            if (picture != null) Markers(shop.pieces, picture.width, picture.height, divider, shopping::pick)
            BeforeLabel(before, state.comparable, redesign, Modifier.align(Alignment.BottomStart))
            state.roomNote?.let { key(shown.id) { RoomChanged(it, state, redesign, Modifier.align(Alignment.TopStart)) } }
            Tag(shown.label, Modifier.align(Alignment.BottomEnd))
        }
    } else {
        Picture((shown ?: state.photo)?.path, "Your room", Modifier.fillMaxWidth().aspectRatio(4f / 3).clip(MaterialTheme.shapes.large))
    }

    Problem(state.error)
    if (!state.generating) {
        if (state.error != null) {
            if (!state.signedIn) Wide("Sign in", onClick = onSignIn)
            else if (state.canRetry) Wide("Try again", onClick = redesign::retry)
            if (state.canTryBackup) Wide("Try the free backup model", primary = false, onClick = redesign::tryBackup)
        }
        if (state.versions.isNotEmpty()) SaveAndShare(state, redesign, share, onSignIn)
        if (shown != null) {
            Wide("Edit one thing", !state.busy, primary = false, onClick = areas::open)
            Row(horizontalArrangement = Arrangement.spacedBy(T.space3.dp)) {
                if (arrange.available) Box(Modifier.weight(1f)) { Wide("Rearrange", !state.busy, primary = false, onClick = arranger::open) }
                Box(Modifier.weight(1f)) { Light(state, redesign) }
            }
            Wide(feng.buttonLabel, primary = false, description = feng.buttonDescription, onClick = fengShui::open)
            if (state.showsVersion) Row(horizontalArrangement = Arrangement.spacedBy(T.space3.dp)) {
                Box(Modifier.weight(1f)) { Wide(state.upscaleLabel, state.canUpscale, primary = false, description = state.upscaleDescription, onClick = redesign::upscale) }
                if (shop.list != null) Box(Modifier.weight(1f)) { Wide("Shop this look", primary = false, onClick = shopping::open) }
            }
            Strip(state, shown, redesign)
            ChangeBox(state, redesign, premiumLeft)
        }
        Wide("Change style or options", primary = false, onClick = redesign::showOptions)
    }
}

/** The room's name. Picking it renames the room. */
@Composable
private fun RoomTitle(name: String, redesign: RedesignModel) {
    var renaming by rememberSaveable { mutableStateOf(false) }
    Row(
        Modifier.heightIn(min = 48.dp).clickable(onClickLabel = "Rename this room", role = Role.Button) { renaming = true },
        Arrangement.spacedBy(T.space2.dp), Alignment.CenterVertically,
    ) {
        Text(name, Modifier.weight(1f, fill = false).semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
        Text("Rename", Modifier.clearAndSetSemantics { }, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodyMedium)
    }
    if (!renaming) return
    var text by rememberSaveable { mutableStateOf(name) }
    val done = { redesign.rename(text); renaming = false }
    AlertDialog(
        onDismissRequest = { renaming = false },
        title = { Text("Name this room") },
        text = {
            OutlinedTextField(
                text, { text = it.take(60) }, Modifier.semantics { contentDescription = "Room name" }, singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done), keyboardActions = KeyboardActions { done() },
            )
        },
        confirmButton = { TextButton(done, enabled = text.isNotBlank()) { Text("Save") } },
        dismissButton = { TextButton({ renaming = false }) { Text("Cancel") } },
    )
}

@Composable
private fun SaveAndShare(state: RedesignState, redesign: RedesignModel, share: ShareModel, onSignIn: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var making by remember { mutableStateOf(false) }
    var sheet by rememberSaveable { mutableStateOf<String?>(null) }
    fun say(text: String) = Toast.makeText(context, text, Toast.LENGTH_LONG).show()
    val keeper = rememberLauncherForActivityResult(CreateDocument("application/pdf")) { to ->
        val file = sheet
        sheet = null
        if (to != null && file != null) scope.launch {
            say(if (withContext(Dispatchers.IO) { copyTo(context, File(file), to) }) "Design sheet saved." else "The design sheet wasn’t saved. Try again in a moment.")
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(T.space3.dp)) {
        Box(Modifier.weight(1f)) {
            Wide(if (state.saving) "Saving…" else if (making) "Making it…" else "Save", state.showsVersion && !state.saving && !making, primary = false) { open = true }
            DropdownMenu(open, { open = false }) {
                if (state.signedIn) DropdownMenuItem({ Text(if (state.canSave) state.saveLabel else "${state.saveLabel} ✓") }, { open = false; redesign.save() }, enabled = state.canSave)
                else DropdownMenuItem({ Text("Sign in to save to my designs") }, { open = false; onSignIn() })
                DropdownMenuItem({ Text("Save picture to this phone") }, {
                    open = false
                    scope.launch {
                        val saved = share.picture()?.let { withContext(Dispatchers.IO) { savePicture(context, File(it)) } } == true
                        say(if (saved) "Saved to your photos." else "The picture wasn’t saved. Try again in a moment.")
                    }
                })
                DropdownMenuItem({ Column { Text("Design sheet (PDF)"); Text("Before and after, colors and shopping list", color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium) } }, {
                    open = false
                    making = true
                    scope.launch {
                        try {
                            val made = share.sheet() ?: return@launch say("The design sheet couldn’t be made. Try again in a moment.")
                            sheet = made
                            keeper.launch(File(made).name)
                        } catch (_: ActivityNotFoundException) { say("There’s no app on this phone for that.") } finally { making = false }
                    }
                }, Modifier.heightIn(min = 56.dp))
            }
        }
        Box(Modifier.weight(1f)) { Wide("Share", primary = false, onClick = share::open) }
    }
    state.notice?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = Color(T.textSecondary)) }
    state.saveProblem?.let {
        Problem(it)
        TextButton(redesign::retrySave) { Text("Try again") }
    }
}

/** "See it in another light": one tap makes a version. */
@Composable
private fun Light(state: RedesignState, redesign: RedesignModel) {
    var open by remember { mutableStateOf(false) }
    Wide("Light", !state.busy, primary = false) { open = true }
    DropdownMenu(open, { open = false }) {
        Text("See it in another light", Modifier.padding(horizontal = T.space3.dp, vertical = T.space2.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Catalog.lightingPresets.forEach { p ->
            DropdownMenuItem(
                { Column { Text(p.label, style = MaterialTheme.typography.titleMedium); Text(p.hint, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium) } },
                { open = false; redesign.relight(p.key) }, Modifier.heightIn(min = 56.dp),
                leadingIcon = { Box(Modifier.size(36.dp).clip(MaterialTheme.shapes.small).drawBehind { sky(p.key) }) },
            )
        }
    }
}

/** A small sky for each light, so the list reads at a glance. */
private fun DrawScope.sky(key: String) {
    val (from, to, lamp) = when (key) {
        "morning" -> Triple(0xFFDFE9F2, 0xFFF6EFE0, null)
        "daylight" -> Triple(0xFFCFE5F7, 0xFFFFFFFF, null)
        "golden" -> Triple(0xFFF6C36B, 0xFFE88A4A, null)
        "evening" -> Triple(0xFF4B4F7A, 0xFFB46F5A, 0xFFF3B968)
        else -> Triple(0xFF141A33, 0xFF2E3557, 0xFFF0B45E)
    }
    drawRect(Brush.linearGradient(listOf(Color(from), Color(to)), Offset(size.width * 0.3f, 0f), Offset(size.width * 0.7f, size.height)))
    lamp?.let { drawCircle(Color(it), size.width * 0.21f, Offset(size.width * 0.7f, size.height * 0.7f)) }
}

/** The photo and its versions. The one picked is what the next change starts from. */
@Composable
private fun Strip(state: RedesignState, shown: Picture, redesign: RedesignModel) {
    Heading("Versions")
    val scroll = rememberScrollState()
    val step = with(LocalDensity.current) { (104 + T.space2).dp.roundToPx() }
    val at = state.pictures.indexOfFirst { it.id == shown.id }
    LaunchedEffect(shown.id, scroll.maxValue) { scroll.animateScrollTo(((at - 1) * step).coerceIn(0, scroll.maxValue)) }
    Row(Modifier.horizontalScroll(scroll), Arrangement.spacedBy(T.space2.dp)) {
        state.pictures.forEach { v ->
            Choice(v.id == shown.id, { redesign.showVersion(v.id) }, Modifier) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Picture(v.path, null, Modifier.size(104.dp, 78.dp), 400)
                    Text(v.label, Modifier.padding(T.space2.dp), style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}

@Composable
private fun ChangeBox(state: RedesignState, redesign: RedesignModel, premiumLeft: Int) {
    val focus = LocalFocusManager.current
    Heading("What would you change?")
    Text("Describe it. Each change makes a new version, and earlier ones stay above.", color = Color(T.textSecondary))
    state.baseNote?.let { note ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(note, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
            TextButton(redesign::showLatest) { Text("Use the latest") }
        }
    }
    WordsBox(state.change, { redesign.state.value.change }, redesign::setChange, "What would you change?", "e.g. make the walls a warm light grey, add more plants near the window…")
    Premium(state.premium, redesign::setPremium, state.signedIn, premiumLeft)
    if (state.offersNext) Wide(state.next.label) { focus.clearFocus(); redesign.makeNext() }
}

/** What's on the left. With more to pick from, it's a menu. */
@Composable
private fun BeforeLabel(before: Picture, choices: List<Picture>, redesign: RedesignModel, modifier: Modifier) = Box(modifier) {
    var open by remember { mutableStateOf(false) }
    if (choices.size < 2) return@Box Tag(before.label)
    Tag("${before.label} ▾", Modifier.clickable(onClickLabel = "Compare with another version", role = Role.DropdownList) { open = true })
    DropdownMenu(open, { open = false }) {
        choices.forEach { c -> DropdownMenuItem({ Text(if (c.id == before.id) "${c.label} ✓" else c.label) }, { open = false; redesign.compareWith(c.id) }) }
    }
}

/** A wall, window or door isn't where it was. What about it opens under the label. */
@Composable
private fun RoomChanged(note: String, state: RedesignState, redesign: RedesignModel, modifier: Modifier) = Box(modifier) {
    var open by remember { mutableStateOf(false) }
    Box(Modifier.heightIn(min = 48.dp).clickable(onClickLabel = "Say what changed", role = Role.Button) { open = true }.padding(T.space2.dp), Alignment.Center) {
        Row(
            Modifier.clip(MaterialTheme.shapes.large).background(Color(T.statusWarning)).padding(horizontal = T.space3.dp, vertical = T.space1.dp),
            Arrangement.spacedBy(T.space1.dp), Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_alert), null, Modifier.size(16.dp), Color.White)
            Text("Room changed", color = Color.White, style = MaterialTheme.typography.bodyMedium)
        }
    }
    DropdownMenu(open, { open = false }) {
        Column(Modifier.widthIn(max = 280.dp).padding(horizontal = T.space4.dp, vertical = T.space2.dp), Arrangement.spacedBy(T.space2.dp)) {
            Text("This version changed the room", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
            Text(note, color = Color(T.textSecondary))
            if (state.canRedoRoom) Wide("Try again", !state.busy) { open = false; redesign.redoRoom() }
            Wide("Keep it", primary = false) { open = false; redesign.keepRoom() }
            state.redoRoomCost?.let { Text(it, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium) }
        }
    }
}

@Composable
private fun Tag(text: String, modifier: Modifier = Modifier) = Box(modifier.heightIn(min = 48.dp).padding(T.space2.dp), Alignment.Center) {
    Text(text, Modifier.clip(MaterialTheme.shapes.small).background(Color(T.surfaceOverlay)).padding(horizontal = T.space2.dp, vertical = T.space1.dp), Color.White, style = MaterialTheme.typography.bodyMedium)
}

@Composable
private fun Heading(text: String) = Text(text, Modifier.padding(top = T.space4.dp).semantics { heading() }, style = MaterialTheme.typography.headlineSmall)

@Composable
fun Problem(text: String?) { text?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Assertive }, color = Color(T.statusError)) } }
