package app.decorait.core.plan

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** Something to draw, in the plan's units. Both apps, pictures and SVG files draw the same list. */
sealed interface PlanShape

/**
 * Lines and curves. [steps] is one after another: 0 x y to move, 1 x y for a
 * line, 2 with a control point and x y, 3 with two control points and x y,
 * and 4 to close. Colors are 0xAARRGGBB.
 */
class PlanPath internal constructor(val steps: DoubleArray, val fill: Long?, val stroke: Long?, val width: Double, /** On and off lengths, or empty. */ val dash: List<Double>, val round: Boolean, /** As wide at any zoom: [width] and [dash] are in the view's points. */ val steady: Boolean = false) : PlanShape {
    /** This phone's own path for [steps], once it's been drawn. */
    internal var made: Any? = null
}

/** Words with their middle at [y]. [align]: 0 starts at [x], 1 ends there, 0.5 has its middle there. */
class PlanText internal constructor(val text: String, val x: Double, val y: Double, val size: Double, val color: Long, val bold: Boolean, val align: Double, val turn: Double, /** A halo in this color, to read over lines. */ val behind: Long?) : PlanShape

/** A picture to trace. [path] is null when this phone can't show it. */
class PlanPicture internal constructor(val id: String, val path: String?, val x: Double, val y: Double, val width: Double, val height: Double, val opacity: Double) : PlanShape

/** Shapes, and the part of the plan to show. */
class PlanDrawing internal constructor(val shapes: List<PlanShape>, val x: Double, val y: Double, val width: Double, val height: Double)

/** Puts shapes on a drawing, moved, turned or flipped. */
internal class Sketch {
    val shapes = mutableListOf<PlanShape>()
    private var m = doubleArrayOf(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    private var turn = 0.0

    /** Within [how], (0, 0) is at [x], [y], turned by [degrees], and stretched. */
    fun at(x: Double, y: Double, degrees: Double = 0.0, sx: Double = 1.0, sy: Double = 1.0, how: Sketch.() -> Unit) {
        val old = m
        val oldTurn = turn
        val c = cos(degrees * PI / 180)
        val s = sin(degrees * PI / 180)
        m = doubleArrayOf(
            (old[0] * c + old[2] * s) * sx, (old[1] * c + old[3] * s) * sx, (old[2] * c - old[0] * s) * sy, (old[3] * c - old[1] * s) * sy,
            old[0] * x + old[2] * y + old[4], old[1] * x + old[3] * y + old[5],
        )
        turn += degrees
        how()
        m = old
        turn = oldTurn
    }

    private fun x(x: Double, y: Double) = m[0] * x + m[2] * y + m[4]
    private fun y(x: Double, y: Double) = m[1] * x + m[3] * y + m[5]

    fun path(steps: List<Double>, fill: Long? = null, stroke: Long? = null, width: Double = 1.0, dash: List<Double> = emptyList(), round: Boolean = false) {
        val out = steps.toDoubleArray()
        var i = 0
        while (i < out.size) {
            val points = when (out[i].toInt()) { 0, 1 -> 1; 2 -> 2; 3 -> 3; else -> 0 }
            for (p in 0 until points) { val a = steps[i + 1 + p * 2]; val b = steps[i + 2 + p * 2]; out[i + 1 + p * 2] = x(a, b); out[i + 2 + p * 2] = y(a, b) }
            i += 1 + points * 2
        }
        shapes += PlanPath(out, fill, stroke, width, dash, round)
    }

    fun line(a: At, b: At, color: Long, width: Double, dash: List<Double> = emptyList(), round: Boolean = false) = path(listOf(0.0, a.x, a.y, 1.0, b.x, b.y), null, color, width, dash, round)
    fun line(x1: Double, y1: Double, x2: Double, y2: Double, color: Long, width: Double, dash: List<Double> = emptyList(), round: Boolean = false) = line(Pt(x1, y1), Pt(x2, y2), color, width, dash, round)
    fun shape(points: List<At>, fill: Long? = null, stroke: Long? = null, width: Double = 1.0, dash: List<Double> = emptyList()) = path(points.flatMapIndexed { i, p -> listOf(if (i == 0) 0.0 else 1.0, p.x, p.y) } + 4.0, fill, stroke, width, dash)
    fun rect(x: Double, y: Double, w: Double, h: Double, fill: Long? = null, stroke: Long? = null, width: Double = 1.0, dash: List<Double> = emptyList()) = shape(listOf(Pt(x, y), Pt(x + w, y), Pt(x + w, y + h), Pt(x, y + h)), fill, stroke, width, dash)

    fun circle(x: Double, y: Double, r: Double, fill: Long? = null, stroke: Long? = null, width: Double = 1.0) = path(arc(x, y, r, 0.0, 2 * PI) + 4.0, fill, stroke, width)
    fun text(text: String, x: Double, y: Double, size: Double, color: Long, bold: Boolean = false, align: Double = 0.5, behind: Long? = null) { shapes += PlanText(text, x(x, y), y(x, y), size, color, bold, align, turn, behind) }

    companion object {
        /** Part of a circle, by angles going clockwise on the page. */
        fun arc(x: Double, y: Double, r: Double, from: Double, sweep: Double): List<Double> {
            val parts = kotlin.math.max(1, kotlin.math.ceil(kotlin.math.abs(sweep) / (PI / 2) - 1e-9).toInt())
            val by = sweep / parts
            val k = 4.0 / 3 * kotlin.math.tan(by / 4) * r
            return listOf(0.0, x + r * cos(from), y + r * sin(from)) + (0 until parts).flatMap { i ->
                val a = from + i * by
                val b = a + by
                listOf(3.0, x + r * cos(a) - k * sin(a), y + r * sin(a) + k * cos(a), x + r * cos(b) + k * sin(b), y + r * sin(b) - k * cos(b), x + r * cos(b), y + r * sin(b))
            }
        }

        /** From "M1 2L3 4Q…Z", with only M, L, Q, C and Z in it. */
        fun steps(d: String): List<Double> = Regex("[MLQCZ]|-?[\\d.]+").findAll(d).map { it.value }.map { when (it) { "M" -> 0.0; "L" -> 1.0; "Q" -> 2.0; "C" -> 3.0; "Z" -> 4.0; else -> it.toDouble() } }.toList()
    }
}

/** The drawing as an SVG file. */
internal fun PlanDrawing.svg(pictures: Map<String, String>): String = buildString {
    fun n(v: Double) = Measure.fixed(v, 2).trimEnd('0').trimEnd('.')
    fun color(c: Long) = "#" + (c and 0xFFFFFF).toString(16).padStart(6, '0')
    fun see(c: Long, name: String) = (c shr 24 and 0xFF).let { if (it == 0xFFL) "" else " $name=\"${n(it / 255.0)}\"" }
    fun words(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
    append("<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" width=\"${n(width)}\" height=\"${n(height)}\" viewBox=\"${n(x)} ${n(y)} ${n(width)} ${n(height)}\">\n")
    for (s in shapes) when (s) {
        is PlanPath -> {
            append("<path d=\"")
            var i = 0
            while (i < s.steps.size) {
                val points = when (s.steps[i].toInt()) { 0 -> { append('M'); 1 }; 1 -> { append('L'); 1 }; 2 -> { append('Q'); 2 }; 3 -> { append('C'); 3 }; else -> { append('Z'); 0 } }
                append((0 until points * 2).joinToString(" ") { n(s.steps[i + 1 + it]) })
                i += 1 + points * 2
            }
            append("\" fill=\"${s.fill?.let(::color) ?: "none"}\"${s.fill?.let { see(it, "fill-opacity") }.orEmpty()}")
            s.stroke?.let { append(" stroke=\"${color(it)}\"${see(it, "stroke-opacity")} stroke-width=\"${n(s.width)}\" stroke-linejoin=\"round\"") }
            if (s.dash.isNotEmpty()) append(" stroke-dasharray=\"${s.dash.joinToString(" ") { n(it) }}\"")
            if (s.round) append(" stroke-linecap=\"round\"")
            append("/>\n")
        }
        is PlanText -> {
            val turned = if (s.turn == 0.0) "" else " transform=\"rotate(${n(s.turn)} ${n(s.x)} ${n(s.y)})\""
            append("<text x=\"${n(s.x)}\" y=\"${n(s.y)}\" font-family=\"Arial, sans-serif\" font-size=\"${n(s.size)}\"${if (s.bold) " font-weight=\"600\"" else ""} fill=\"${color(s.color)}\" text-anchor=\"${when (s.align) { 0.0 -> "start"; 1.0 -> "end"; else -> "middle" }}\" dominant-baseline=\"central\"$turned>${words(s.text)}</text>\n")
        }
        is PlanPicture -> pictures[s.id]?.let { append("<image x=\"${n(s.x)}\" y=\"${n(s.y)}\" width=\"${n(s.width)}\" height=\"${n(s.height)}\" opacity=\"${n(s.opacity)}\" preserveAspectRatio=\"none\" href=\"${words(it)}\" xlink:href=\"${words(it)}\"/>\n") }
    }
    append("</svg>\n")
}

/** Around every line and word, where the web keeps to the walls and cuts off an outer door's swing or a measurement. */
internal fun List<PlanShape>.around(margin: Double): Box? = Box.around(flatMap { shape ->
    when (shape) {
        is PlanPath -> buildList {
            var i = 0
            while (i < shape.steps.size) {
                val points = when (shape.steps[i].toInt()) { 2 -> 2; 3 -> 3; 4 -> 0; else -> 1 }
                for (p in 0 until points) add(Pt(shape.steps[i + 1 + p * 2], shape.steps[i + 2 + p * 2]))
                i += 1 + points * 2
            }
        }
        // Wide enough for any font, and turned or not.
        is PlanText -> (shape.text.length * shape.size * 0.65).let { listOf(Pt(shape.x - it * shape.align, shape.y - shape.size / 2), Pt(shape.x + it * (1 - shape.align), shape.y + shape.size / 2)) }
        is PlanPicture -> listOf(Pt(shape.x, shape.y), Pt(shape.x + shape.width, shape.y + shape.height))
    }
})?.let { Box(it.x - margin, it.y - margin, it.width + margin * 2, it.height + margin * 2) }
