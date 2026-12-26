package app.decorait.core.image

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import app.decorait.core.plan.PlanPath
import app.decorait.core.plan.PlanPicture
import app.decorait.core.plan.PlanShape
import app.decorait.core.plan.PlanText

/** Draws a plan's shapes: on the screen, and into a picture file. */
class PlanPen {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val face = Typeface.DEFAULT
    private val bold = Typeface.create(Typeface.DEFAULT, 600, false)

    fun draw(canvas: Canvas, shapes: List<PlanShape>, /** For what stays as wide. */ zoom: Double = 1.0, picture: (PlanPicture) -> Bitmap?) {
        for (s in shapes) when (s) {
            is PlanPath -> {
                val path = s.made as? Path ?: trace(s.steps).also { s.made = it }
                s.fill?.let { paint.reset(it); canvas.drawPath(path, paint) }
                s.stroke?.let {
                    paint.reset(it)
                    paint.style = Paint.Style.STROKE
                    val by = if (s.steady) 1 / zoom else 1.0
                    paint.strokeWidth = (s.width * by).toFloat()
                    paint.strokeJoin = Paint.Join.ROUND
                    paint.strokeCap = if (s.round) Paint.Cap.ROUND else Paint.Cap.BUTT
                    if (s.dash.isNotEmpty()) paint.pathEffect = DashPathEffect(FloatArray(s.dash.size) { i -> (s.dash[i] * by).toFloat() }, 0f)
                    canvas.drawPath(path, paint)
                }
            }
            is PlanText -> {
                // Letters are shaped at a size fonts are made for, then scaled.
                paint.reset(s.color)
                paint.typeface = if (s.bold) bold else face
                paint.textSize = LETTERS
                val by = (s.size / LETTERS).toFloat()
                canvas.save()
                canvas.translate(s.x.toFloat(), s.y.toFloat())
                canvas.rotate(s.turn.toFloat())
                canvas.scale(by, by)
                val x = -paint.measureText(s.text) * s.align.toFloat()
                val y = -(paint.ascent() + paint.descent()) / 2
                s.behind?.let {
                    paint.color = it.toInt()
                    paint.style = Paint.Style.STROKE
                    paint.strokeWidth = LETTERS * 0.3f
                    paint.strokeJoin = Paint.Join.ROUND
                    canvas.drawText(s.text, x, y, paint)
                    paint.style = Paint.Style.FILL
                    paint.color = s.color.toInt()
                }
                canvas.drawText(s.text, x, y, paint)
                canvas.restore()
            }
            is PlanPicture -> picture(s)?.let {
                paint.reset(0xFF000000)
                paint.alpha = (s.opacity * 255).toInt().coerceIn(0, 255)
                canvas.drawBitmap(it, null, RectF(s.x.toFloat(), s.y.toFloat(), (s.x + s.width).toFloat(), (s.y + s.height).toFloat()), paint)
            }
        }
    }

    private fun Paint.reset(ink: Long) { reset(); flags = Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG; color = ink.toInt() }

    private fun trace(steps: DoubleArray): Path {
        val path = Path()
        var i = 0
        fun n(k: Int) = steps[i + k].toFloat()
        while (i < steps.size) when (steps[i].toInt()) {
            0 -> { path.moveTo(n(1), n(2)); i += 3 }
            1 -> { path.lineTo(n(1), n(2)); i += 3 }
            2 -> { path.quadTo(n(1), n(2), n(3), n(4)); i += 5 }
            3 -> { path.cubicTo(n(1), n(2), n(3), n(4), n(5), n(6)); i += 7 }
            else -> { path.close(); i += 1 }
        }
        return path
    }

    private companion object { const val LETTERS = 48f }
}
