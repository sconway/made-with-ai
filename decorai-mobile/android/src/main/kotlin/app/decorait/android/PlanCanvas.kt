package app.decorait.android

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.widget.Toast
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.core.content.FileProvider
import androidx.core.graphics.withSave
import app.decorait.core.image.PlanPen
import app.decorait.core.plan.PlanDrawing
import app.decorait.core.plan.PlanPicture
import app.decorait.core.plan.PlanShape
import java.io.File
import kotlin.math.min

/** Where a drawing goes in a view: its scale, and its left and top. */
fun PlanDrawing.fit(width: Float, height: Float): Triple<Float, Float, Float> {
    val by = min(width / this.width, height / this.height).toFloat()
    return Triple(by, (width - this.width.toFloat() * by) / 2 - x.toFloat() * by, (height - this.height.toFloat() * by) / 2 - y.toFloat() * by)
}

/** A plan that's only looked at. */
@Composable
fun PlanPreview(drawing: PlanDrawing, description: String?, modifier: Modifier = Modifier) {
    val pen = remember { PlanPen() }
    val pictures = tracedPictures(drawing.shapes)
    Canvas(if (description == null) modifier else modifier.semantics { contentDescription = description }) {
        val (by, left, top) = drawing.fit(size.width, size.height)
        drawIntoCanvas { c -> c.nativeCanvas.withSave { translate(left, top); scale(by, by); pen.draw(this, drawing.shapes) { pictures[it.path] } } }
    }
}

/** The pictures under a plan, read once each. */
@Composable
fun tracedPictures(shapes: List<PlanShape>): Map<String?, Bitmap?> =
    shapes.filterIsInstance<PlanPicture>().mapNotNull { it.path }.distinct().associateWith { rememberPicture(it, 2048).value?.asAndroidBitmap() }

/** To another app. */
fun sendFile(context: Context, path: String, type: String) {
    val file = FileProvider.getUriForFile(context, "${context.packageName}.files", File(path))
    val send = Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, file).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    send.clipData = ClipData.newRawUri(null, file) // for the preview, and the permission
    try { context.startActivity(Intent.createChooser(send, null)) } catch (_: ActivityNotFoundException) {
        Toast.makeText(context, "There’s no app on this phone for that.", Toast.LENGTH_LONG).show()
    }
}
