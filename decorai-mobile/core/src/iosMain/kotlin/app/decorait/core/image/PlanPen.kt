@file:OptIn(ExperimentalForeignApi::class)

package app.decorait.core.image

import app.decorait.core.plan.PlanPath
import app.decorait.core.plan.PlanPicture
import app.decorait.core.plan.PlanShape
import app.decorait.core.plan.PlanText
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.useContents
import kotlinx.cinterop.usePinned
import platform.CoreGraphics.CGContextRestoreGState
import platform.CoreGraphics.CGContextRotateCTM
import platform.CoreGraphics.CGContextSaveGState
import platform.CoreGraphics.CGContextScaleCTM
import platform.CoreGraphics.CGContextTranslateCTM
import platform.CoreGraphics.CGPointMake
import platform.CoreGraphics.CGRectMake
import platform.CoreGraphics.CGBlendMode
import platform.CoreGraphics.CGLineCap
import platform.CoreGraphics.CGLineJoin
import platform.Foundation.NSString
import platform.UIKit.NSFontAttributeName
import platform.UIKit.NSForegroundColorAttributeName
import platform.UIKit.NSStrokeColorAttributeName
import platform.UIKit.NSStrokeWidthAttributeName
import platform.UIKit.UIBezierPath
import platform.UIKit.UIFont
import platform.UIKit.UIFontWeightRegular
import platform.UIKit.UIFontWeightSemibold
import platform.UIKit.UIGraphicsGetCurrentContext
import platform.UIKit.UIImage
import platform.UIKit.drawAtPoint
import platform.UIKit.sizeWithAttributes
import kotlin.math.PI

/** Draws a plan's shapes where UIKit is drawing: on the screen, and into a picture file. */
object PlanPen {
    private const val LETTERS = 48.0
    private val plain by lazy { UIFont.systemFontOfSize(LETTERS, UIFontWeightRegular) }
    private val bold by lazy { UIFont.systemFontOfSize(LETTERS, UIFontWeightSemibold) }

    @Suppress("CAST_NEVER_SUCCEEDS")
    fun draw(shapes: List<PlanShape>, zoom: Double, picture: (PlanPicture) -> UIImage?) {
        val page = UIGraphicsGetCurrentContext()
        for (s in shapes) when (s) {
            is PlanPath -> {
                // A copy shares the points; its width and dashes are its own.
                val path = (s.made as? UIBezierPath ?: trace(s.steps).also { s.made = it }).copy() as UIBezierPath
                s.fill?.let { AppleImages.ink(it).setFill(); path.fill() }
                s.stroke?.let {
                    AppleImages.ink(it).setStroke()
                    val by = if (s.steady) 1 / zoom else 1.0
                    path.lineWidth = s.width * by
                    path.lineJoinStyle = CGLineJoin.kCGLineJoinRound
                    path.lineCapStyle = if (s.round) CGLineCap.kCGLineCapRound else CGLineCap.kCGLineCapButt
                    if (s.dash.isNotEmpty()) s.dash.map { it * by }.toDoubleArray().usePinned { d -> path.setLineDash(d.addressOf(0), s.dash.size.convert(), 0.0) }
                    path.stroke()
                }
            }
            is PlanText -> {
                // Letters are shaped at a size fonts are made for, then scaled.
                val font = if (s.bold) bold else plain
                val words = s.text as NSString
                val look = mapOf<Any?, Any?>(NSFontAttributeName to font, NSForegroundColorAttributeName to AppleImages.ink(s.color))
                val wide = words.sizeWithAttributes(look).useContents { width }
                CGContextSaveGState(page)
                CGContextTranslateCTM(page, s.x, s.y)
                CGContextRotateCTM(page, s.turn * PI / 180)
                CGContextScaleCTM(page, s.size / LETTERS, s.size / LETTERS)
                val at = CGPointMake(-wide * s.align, -font.lineHeight / 2)
                s.behind?.let { words.drawAtPoint(at, mapOf<Any?, Any?>(NSFontAttributeName to font, NSStrokeColorAttributeName to AppleImages.ink(it), NSStrokeWidthAttributeName to 30.0)) }
                words.drawAtPoint(at, look)
                CGContextRestoreGState(page)
            }
            is PlanPicture -> picture(s)?.drawInRect(CGRectMake(s.x, s.y, s.width, s.height), CGBlendMode.kCGBlendModeNormal, s.opacity)
        }
    }

    private fun trace(steps: DoubleArray) = UIBezierPath().apply {
        var i = 0
        fun p(k: Int) = CGPointMake(steps[i + k * 2 - 1], steps[i + k * 2])
        while (i < steps.size) when (steps[i].toInt()) {
            0 -> { moveToPoint(p(1)); i += 3 }
            1 -> { addLineToPoint(p(1)); i += 3 }
            2 -> { addQuadCurveToPoint(p(2), p(1)); i += 5 }
            3 -> { addCurveToPoint(p(3), p(1), p(2)); i += 7 }
            else -> { closePath(); i += 1 }
        }
    }
}
