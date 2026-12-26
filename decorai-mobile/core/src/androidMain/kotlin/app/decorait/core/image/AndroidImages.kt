package app.decorait.core.image

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import app.decorait.core.design.PixelSize
import app.decorait.core.plan.PlanDrawing
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import kotlin.math.max
import kotlin.math.roundToInt

internal object AndroidImages : ImageTools {
    override fun toRoomPhoto(bytes: ByteArray, maxEdge: Int) = decode(bytes) { w, h ->
        val scale = minOf(1.0, maxEdge.toDouble() / max(w, h))
        PixelSize(max(1, (w * scale).roundToInt()), max(1, (h * scale).roundToInt()))
    }?.let { photo -> draw(photo, Rect(0, 0, photo.width, photo.height), photo.width, photo.height, 88) }

    override fun size(bytes: ByteArray): PixelSize? {
        var size: PixelSize? = null
        // Stops once the header is read: no pixels are decoded.
        attempt { ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { _, info, _ -> size = PixelSize(info.size.width, info.size.height); throw Stop } }
        return size
    }

    override fun pixels(bytes: ByteArray, width: Int) = read(bytes) { w, h -> PixelSize(width, max(1, (h.toDouble() * width / w).roundToInt())) }
    override fun pixels(bytes: ByteArray, size: PixelSize) = read(bytes) { _, _ -> size }

    private fun read(bytes: ByteArray, target: (Int, Int) -> PixelSize): Pixels? = attempt {
        val picture = decode(bytes, target) ?: return@attempt null
        val rgba = ByteBuffer.allocate(picture.byteCount)
        picture.copyPixelsToBuffer(rgba)
        Pixels(picture.width, picture.height, rgba.array()).also { picture.recycle() }
    }

    override fun jpeg(pixels: Pixels, quality: Int) = write(pixels, Bitmap.CompressFormat.JPEG, quality)
    override fun png(pixels: Pixels) = write(pixels, Bitmap.CompressFormat.PNG, 100)

    private fun write(pixels: Pixels, format: Bitmap.CompressFormat, quality: Int): ByteArray? = attempt {
        val page = bitmap(pixels)
        ByteArrayOutputStream().also { page.compress(format, quality, it) }.toByteArray().also { page.recycle() }
    }

    fun bitmap(pixels: Pixels): Bitmap = Bitmap.createBitmap(pixels.width, pixels.height, Bitmap.Config.ARGB_8888).apply { copyPixelsFromBuffer(ByteBuffer.wrap(pixels.rgba)) }

    override fun reshape(bytes: ByteArray, plan: ShapePlan) = decode(bytes) { w, h -> PixelSize(w, h) }
        ?.let { draw(it, Rect(plan.x, plan.y, plan.x + plan.cropWidth, plan.y + plan.cropHeight), plan.width, plan.height, 92) }

    override fun card(pictures: List<ByteArray>, plan: CardPlan): ByteArray? = attempt {
        val page = Bitmap.createBitmap(plan.width, plan.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(page)
        canvas.drawColor(CardPlan.PAPER.toInt())
        for (p in plan.panels) {
            val picture = decode(pictures[p.picture]) { w, h -> minOf(1.0, 2048.0 / max(w, h)).let { PixelSize(max(1, (w * it).roundToInt()), max(1, (h * it).roundToInt())) } } ?: return@attempt null
            val frame = RectF(p.x.toFloat(), p.y.toFloat(), (p.x + p.width).toFloat(), (p.y + p.height).toFloat())
            val part = Rect((p.left * picture.width).roundToInt(), (p.top * picture.height).roundToInt(), ((p.left + p.across) * picture.width).roundToInt(), ((p.top + p.down) * picture.height).roundToInt())
            canvas.save()
            canvas.clipPath(Path().apply { addRoundRect(frame, CardPlan.RADIUS.toFloat(), CardPlan.RADIUS.toFloat(), Path.Direction.CW) })
            canvas.drawBitmap(picture, part, frame, Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG))
            canvas.restore()
            picture.recycle()
            p.label?.let { label ->
                val text = pen(CardPlan.LABEL_SIZE, Typeface.create(Typeface.DEFAULT, 600, false), Color.WHITE)
                val x = p.x + CardPlan.LABEL_INSET
                val bottom = p.y + p.height - CardPlan.LABEL_INSET
                val pill = RectF(x.toFloat(), (bottom - CardPlan.LABEL_HEIGHT).toFloat(), (x + text.measureText(label) + CardPlan.LABEL_PAD * 2).toFloat(), bottom.toFloat())
                canvas.drawRoundRect(pill, pill.height() / 2, pill.height() / 2, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = CardPlan.PILL.toInt() })
                canvas.write(label, x + CardPlan.LABEL_PAD, bottom - CardPlan.LABEL_HEIGHT / 2, text)
            }
        }
        for (r in plan.rects) canvas.drawRect(r.x.toFloat(), r.y.toFloat(), (r.x + r.width).toFloat(), (r.y + r.height).toFloat(), Paint().apply { color = r.color.toInt() })
        for (d in plan.dots) for ((ink, how) in listOf(d.color to Paint.Style.FILL, d.rim to Paint.Style.STROKE))
            canvas.drawCircle(d.x.toFloat(), d.y.toFloat(), d.radius.toFloat(), Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ink.toInt(); style = how; strokeWidth = 2f })
        var end = 0.0
        for (t in plan.texts) {
            val pen = pen(t.size, face(t.weight, t.serif), t.color.toInt()).apply { letterSpacing = (t.spacing / t.size).toFloat() }
            val width = pen.measureText(t.text)
            val x = if (t.after) end + t.x else if (t.fromRight) t.x - width else t.x
            if (t.onLine) canvas.drawText(t.text, x.toFloat(), t.middle.toFloat(), pen) else canvas.write(t.text, x, t.middle, pen)
            end = x + width
        }
        ByteArrayOutputStream().also { page.compress(Bitmap.CompressFormat.JPEG, plan.quality, it) }.toByteArray().also { page.recycle() }
    }

    override fun plan(drawing: PlanDrawing, width: Int, height: Int, pictures: Map<String, ByteArray>, quality: Int?): ByteArray? = attempt {
        val page = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(page)
        canvas.drawColor(Color.WHITE)
        canvas.scale((width / drawing.width).toFloat(), (height / drawing.height).toFloat())
        canvas.translate(-drawing.x.toFloat(), -drawing.y.toFloat())
        val decoded = pictures.mapNotNull { (id, bytes) -> decode(bytes) { w, h -> minOf(1.0, 2048.0 / max(w, h)).let { PixelSize(max(1, (w * it).roundToInt()), max(1, (h * it).roundToInt())) } }?.let { id to it } }.toMap()
        PlanPen().draw(canvas, drawing.shapes) { decoded[it.id] }
        ByteArrayOutputStream().also { page.compress(if (quality == null) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG, quality ?: 100, it) }.toByteArray().also { page.recycle() }
    }

    override fun widthOf(text: String, size: Double, weight: Int, serif: Boolean) = pen(size, face(weight, serif), Color.BLACK).measureText(text).toDouble()

    private fun face(weight: Int, serif: Boolean): Typeface = if (serif) Typeface.SERIF else if (weight == 400) Typeface.DEFAULT else Typeface.create(Typeface.DEFAULT, weight, false)
    private fun pen(size: Double, face: Typeface, ink: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = size.toFloat(); typeface = face; color = ink }
    private fun Canvas.write(text: String, x: Double, middle: Double, pen: Paint) = drawText(text, x.toFloat(), (middle - (pen.ascent() + pen.descent()) / 2).toFloat(), pen)

    /** Turned the right way up, in ordinary colors, in memory the CPU can read. */
    private fun decode(bytes: ByteArray, target: (Int, Int) -> PixelSize): Bitmap? = attempt {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
            val size = target(info.size.width, info.size.height)
            decoder.setTargetSize(size.width, size.height)
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
        }
    }

    private fun draw(source: Bitmap, part: Rect, width: Int, height: Int, quality: Int): ByteArray? = attempt {
        val page = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        Canvas(page).apply {
            drawColor(Color.WHITE) // a JPEG has no see-through
            drawBitmap(source, part, Rect(0, 0, width, height), Paint(Paint.FILTER_BITMAP_FLAG))
        }
        source.recycle()
        ByteArrayOutputStream().also { page.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray().also { page.recycle() }
    }

    private object Stop : RuntimeException() { private fun readResolve(): Any = Stop }

    private fun <T> attempt(block: () -> T): T? = try {
        block()
    } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
}

/** For the screen. Null if the phone is out of memory. */
fun Pixels.toBitmap(): Bitmap? = try { AndroidImages.bitmap(this) } catch (_: OutOfMemoryError) { null }
