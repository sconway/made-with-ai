package app.decorait.core.arrange

import app.decorait.core.area.Box
import app.decorait.core.area.rounded
import app.decorait.core.area.u
import app.decorait.core.image.Pixels
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** Part of a drawing, its top left at [x], [y]. Its colors are multiplied by how see-through they are. */
internal class Part(val x: Int, val y: Int, val pixels: Pixels)

/** A small opacity map, read between its pixels at fractions of the picture: 0 to 255. */
internal class Soft(private val map: ByteArray, private val w: Int, private val h: Int) {
    fun at(x: Double, y: Double): Double {
        val gx = (x * w - 0.5).coerceIn(0.0, w - 1.0)
        val gy = (y * h - 0.5).coerceIn(0.0, h - 1.0)
        val x0 = gx.toInt()
        val a = gy.toInt() * w
        val x1 = min(w - 1, x0 + 1)
        val b = min(h - 1, gy.toInt() + 1) * w
        val fx = gx - x0
        val fy = gy - gy.toInt()
        return (map.u(a + x0) * (1 - fx) + map.u(a + x1) * fx) * (1 - fy) + (map.u(b + x0) * (1 - fx) + map.u(b + x1) * fx) * fy
    }
}

/** At another size, every pixel counted when it shrinks. */
internal fun Pixels.resized(w: Int, h: Int): Pixels {
    if (w == width && h == height) return this
    val across = Weights(width, w)
    val down = Weights(height, h)
    val rows = FloatArray(w * height * 3)
    for (y in 0 until height) for (x in 0 until w) {
        var r = 0f; var g = 0f; var b = 0f
        for (k in 0 until across.span) {
            val weight = across.weight[x * across.span + k]
            if (weight == 0f) continue
            val i = (y * width + min(width - 1, across.from[x] + k)) * 4
            r += rgba.u(i) * weight; g += rgba.u(i + 1) * weight; b += rgba.u(i + 2) * weight
        }
        val o = (y * w + x) * 3
        rows[o] = r; rows[o + 1] = g; rows[o + 2] = b
    }
    val out = ByteArray(w * h * 4)
    val line = FloatArray(w * 3)
    for (y in 0 until h) {
        line.fill(0f)
        for (k in 0 until down.span) {
            val weight = down.weight[y * down.span + k]
            if (weight == 0f) continue
            val from = min(height - 1, down.from[y] + k) * w * 3
            for (i in line.indices) line[i] += rows[from + i] * weight
        }
        for (x in 0 until w) {
            val o = (y * w + x) * 4
            for (c in 0..2) out[o + c] = (line[x * 3 + c] + 0.5f).toInt().coerceIn(0, 255).toByte()
            out[o + 3] = -1
        }
    }
    return Pixels(w, h, out)
}

/** For each of [to] pixels: the first of the [from] it's made of, and how much each counts. */
private class Weights(from: Int, to: Int) {
    private val ratio = from.toDouble() / to
    private val reach = max(1.0, ratio)
    val span = ceil(reach * 2).toInt() + 1
    val from = IntArray(to)
    val weight = FloatArray(to * span)
    init {
        for (i in 0 until to) {
            val middle = (i + 0.5) * ratio
            val first = max(0, floor(middle - reach).toInt())
            this.from[i] = first
            var sum = 0.0
            val own = DoubleArray(span) { k -> (if (first + k < from) max(0.0, 1 - abs(first + k + 0.5 - middle) / reach) else 0.0).also { sum += it } }
            for (k in 0 until span) weight[i * span + k] = (own[k] / sum).toFloat()
        }
    }
}

/** A color between a picture's pixels, at a fraction of it. */
internal fun Pixels.sample(x: Double, y: Double, out: DoubleArray) {
    val gx = (x * width - 0.5).coerceIn(0.0, width - 1.0)
    val gy = (y * height - 0.5).coerceIn(0.0, height - 1.0)
    val x0 = gx.toInt()
    val y0 = gy.toInt()
    val a = (y0 * width + x0) * 4
    val b = (y0 * width + min(width - 1, x0 + 1)) * 4
    val c = (min(height - 1, y0 + 1) * width + x0) * 4
    val d = c + b - a
    val fx = gx - x0
    val fy = gy - y0
    for (k in 0..2) out[k] = (rgba.u(a + k) * (1 - fx) + rgba.u(b + k) * fx) * (1 - fy) + (rgba.u(c + k) * (1 - fx) + rgba.u(d + k) * fx) * fy
}

/** One color over what's at byte [o]. [alpha]: 0 to 255. */
internal fun Pixels.put(o: Int, color: DoubleArray, alpha: Double) {
    val a = alpha / 255
    for (k in 0..2) rgba[o + k] = rounded((rgba.u(o + k) * (1 - a) + color[k] * a).coerceIn(0.0, 255.0)).toByte()
}

internal fun Pixels.copy() = Pixels(width, height, rgba.copyOf())

/**
 * Part of the model's picture, its colors matched to the photo's, over this one.
 * @param around the part's bounds, in the w × h it was worked out at
 */
internal fun Pixels.blend(made: Pixels, soft: Soft, around: Bounds, drift: Cells, w: Int, h: Int) {
    val color = DoubleArray(3)
    val off = DoubleArray(3)
    for (y in floor(around.y0.toDouble() * height / h).toInt() until min(height, ceil(around.y1.toDouble() * height / h).toInt())) {
        val fy = (y + 0.5) / height
        for (x in floor(around.x0.toDouble() * width / w).toInt() until min(width, ceil(around.x1.toDouble() * width / w).toInt())) {
            val fx = (x + 0.5) / width
            val a = soft.at(fx, fy)
            if (a < 0.5) continue
            made.sample(fx, fy, color)
            drift.at((fx * w - 0.5).coerceIn(0.0, w - 1.0), (fy * h - 0.5).coerceIn(0.0, h - 1.0), off)
            for (k in 0..2) color[k] = (color[k] + off[k]).coerceIn(0.0, 255.0)
            put((y * width + x) * 4, color, a)
        }
    }
}

/** Another picture the same size over this one, where [soft] says. */
internal fun Pixels.over(other: Pixels, soft: Soft) {
    val color = DoubleArray(3)
    for (y in 0 until height) for (x in 0 until width) {
        val a = soft.at((x + 0.5) / width, (y + 0.5) / height)
        if (a < 0.5) continue
        val o = (y * width + x) * 4
        if (a >= 254.5) { for (k in o..o + 2) rgba[k] = other.rgba[k]; continue }
        for (k in 0..2) color[k] = other.rgba.u(o + k).toDouble()
        put(o, color, a)
    }
}

internal fun Pixels.over(part: Part) {
    val p = part.pixels
    for (y in max(0, -part.y) until min(p.height, height - part.y)) for (x in max(0, -part.x) until min(p.width, width - part.x)) {
        val i = (y * p.width + x) * 4
        val a = p.rgba.u(i + 3)
        if (a == 0) continue
        val o = ((y + part.y) * width + x + part.x) * 4
        for (k in 0..2) rgba[o + k] = min(255, p.rgba.u(i + k) + (rgba.u(o + k) * (255 - a) + 127) / 255).toByte()
    }
}

/** The outline of a box, [line] pixels thick, centered on its edge. */
internal fun Pixels.frame(x0: Double, y0: Double, x1: Double, y1: Double, line: Int, color: DoubleArray) {
    val half = line / 2.0
    fun fill(l: Double, t: Double, r: Double, b: Double) {
        for (y in max(0, rounded(t)) until min(height, rounded(b))) for (x in max(0, rounded(l)) until min(width, rounded(r))) put((y * width + x) * 4, color, 255.0)
    }
    fill(x0 - half, y0 - half, x1 + half, y0 + half)
    fill(x0 - half, y1 - half, x1 + half, y1 + half)
    fill(x0 - half, y0 - half, x0 + half, y1 + half)
    fill(x1 - half, y0 - half, x1 + half, y1 + half)
}

/** [color] over this, as strongly as [soft] says. */
internal fun Pixels.tint(soft: Soft, color: DoubleArray) {
    for (y in 0 until height) for (x in 0 until width) {
        val a = soft.at((x + 0.5) / width, (y + 0.5) / height)
        if (a >= 0.5) put((y * width + x) * 4, color, a)
    }
}

/** A smooth fill, worked out at w × h, over this where [soft] says. */
internal fun Pixels.fill(cells: Cells, soft: Soft, around: Bounds, w: Int, h: Int) {
    val color = DoubleArray(3)
    for (y in around.y0 * height / h until min(height, around.y1 * height / h + 1)) for (x in around.x0 * width / w until min(width, around.x1 * width / w + 1)) {
        val fx = (x + 0.5) / width
        val fy = (y + 0.5) / height
        val a = soft.at(fx, fy)
        if (a < 0.5) continue
        cells.at(fx * w, fy * h, color)
        put((y * width + x) * 4, color, a)
    }
}

/** A piece cut out of [photo], at another place and size. */
internal fun Pixels.piece(photo: Pixels, soft: Soft, box: Box, at: Place, strength: Double) {
    val color = DoubleArray(3)
    val to = Shapes.targetBox(box, at)
    val mid = (box.left + box.right) / 2
    // Its finished shape can be a little larger than its outlines.
    val padX = (to.right - to.left) * 0.1
    val padY = (to.bottom - to.top) * 0.1
    for (y in max(0, floor((to.top - padY) * height).toInt()) until min(height, ceil((to.bottom + padY) * height).toInt())) {
        val fy = ((y + 0.5) / height - at.foot) / at.scale + box.bottom
        if (fy !in 0.0..1.0) continue
        for (x in max(0, floor((to.left - padX) * width).toInt()) until min(width, ceil((to.right + padX) * width).toInt())) {
            val fx = ((x + 0.5) / width - at.x) / at.scale + mid
            if (fx !in 0.0..1.0) continue
            val a = soft.at(fx, fy) * strength
            if (a < 0.5) continue
            photo.sample(fx, fy, color)
            put((y * width + x) * 4, color, a)
        }
    }
}
