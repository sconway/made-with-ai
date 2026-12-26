package app.decorait.android

import android.content.ContentValues
import android.content.Context
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import kotlin.math.max

/** Pictures that came with the app, as paths. */
fun sampleRoom(file: String) = "${ASSET}samples/$file"
fun stylePicture(id: String) = "${ASSET}styles/$id.jpg"
private const val ASSET = "asset:"

/** The picture in a file, no larger than [maxEdge]; null until it's read, or if it can't be. */
@Composable
fun rememberPicture(path: String?, maxEdge: Int): State<ImageBitmap?> {
    val assets = LocalContext.current.assets
    return produceState(null, path, maxEdge) { value = path?.let {
        withContext(Dispatchers.IO) {
            try {
                ImageDecoder.decodeBitmap(if (it.startsWith(ASSET)) ImageDecoder.createSource(assets, it.removePrefix(ASSET)) else ImageDecoder.createSource(File(it))) { decoder, info, _ ->
                    val shrink = maxEdge.toFloat() / max(info.size.width, info.size.height)
                    if (shrink < 1) decoder.setTargetSize(max(1, (info.size.width * shrink).toInt()), max(1, (info.size.height * shrink).toInt()))
                }.asImageBitmap()
            } catch (_: IOException) { null }
        }
    } }
}

@Composable
fun Picture(path: String?, description: String?, modifier: Modifier = Modifier, maxEdge: Int = 1600) {
    val picture by rememberPicture(path, maxEdge)
    Box(modifier) { picture?.let { Image(it, description, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) } }
}

/** All of the picture, in its own shape, with room left for what's under it. */
@Composable
fun WholePicture(path: String?, description: String, modifier: Modifier = Modifier) {
    val picture by rememberPicture(path, 1600)
    Box(Modifier.fillMaxWidth().height(300.dp), Alignment.Center) {
        picture?.let { Image(it, description, Modifier.aspectRatio(it.width.toFloat() / it.height).then(modifier), contentScale = ContentScale.Fit) }
    }
}

/** Into the phone's gallery, in an album of the app's own. Needs no permission. */
fun savePicture(context: Context, file: File): Boolean {
    val gallery = context.contentResolver
    val details = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, file.name)
        put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
        put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/DecorAIt")
        put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    val entry = try { gallery.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), details) } catch (_: IllegalArgumentException) { null } catch (_: IllegalStateException) { null } ?: return false
    return try {
        (gallery.openOutputStream(entry) ?: throw IOException()).use { out -> file.inputStream().use { it.copyTo(out) } }
        gallery.update(entry, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null) > 0
    } catch (_: IOException) {
        gallery.delete(entry, null, null) // never half a picture
        false
    }
}

/** Where they chose to keep it. */
fun copyTo(context: Context, file: File, to: Uri): Boolean = try {
    (context.contentResolver.openOutputStream(to, "wt") ?: throw IOException()).use { out -> file.inputStream().use { it.copyTo(out) } }
    true
} catch (_: IOException) { false } catch (_: SecurityException) { false }

/** Two pictures of the same room with a divider to drag across. [labels] are laid over them, given the second one and where the divider is. */
@Composable
fun Compare(before: String, after: String, description: String, modifier: Modifier = Modifier, labels: @Composable BoxScope.(ImageBitmap?, () -> Float) -> Unit) {
    val left by rememberPicture(before, 2048)
    val right by rememberPicture(after, 2048)
    var at by rememberSaveable { mutableFloatStateOf(0.5f) }
    Box(
        modifier.fillMaxWidth().aspectRatio(left?.let { it.width.toFloat() / it.height } ?: (4f / 3)).clipToBounds()
            .pointerInput(Unit) { detectTapGestures { at = (it.x / size.width).coerceIn(0f, 1f) } }
            .pointerInput(Unit) { detectHorizontalDragGestures { change, _ -> change.consume(); at = (change.position.x / size.width).coerceIn(0f, 1f) } }
            .semantics {
                contentDescription = description
                progressBarRangeInfo = ProgressBarRangeInfo(at, 0f..1f, 9)
                setProgress { at = it.coerceIn(0f, 1f); true }
            },
    ) {
        right?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
        left?.let {
            Image(it, null, Modifier.fillMaxSize().drawWithContent {
                val x = size.width * at
                clipRect(right = x) { this@drawWithContent.drawContent() }
                drawLine(Color.White, Offset(x, 0f), Offset(x, size.height), 3.dp.toPx())
                drawCircle(Color.Black.copy(alpha = 0.25f), 19.dp.toPx(), Offset(x, size.height / 2))
                drawCircle(Color.White, 18.dp.toPx(), Offset(x, size.height / 2))
                for (side in listOf(-1f, 1f)) {
                    val tip = Offset(x + side * 10.dp.toPx(), size.height / 2)
                    for (end in listOf(-1f, 1f)) drawLine(Color.DarkGray, tip, Offset(x + side * 5.dp.toPx(), size.height / 2 + end * 5.dp.toPx()), 2.dp.toPx())
                }
            }, contentScale = ContentScale.Crop)
        }
        labels(right) { at }
    }
}
