package app.decorait.core.plan

import kotlin.math.max
import kotlin.math.min

// What each piece of furniture is besides its drawing: the web app's src/planGeometry.js and src/room3d.

/** How far each arm of an L-shaped piece comes out from the wall, in feet. */
private val L_SHAPED = mapOf("sectional" to 3.0, "corner-desk" to 2.2)

/** Rugs lie under the rest of the furniture. */
internal fun isRug(type: String) = type == "area-rug" || type == "round-rug" || type == "floor-mat"

/** Whether a piece stands in nobody's way: a large rug, or a light on the ceiling. */
internal fun isOutOfTheWay(type: String) = type == "area-rug" || type == "round-rug" || type == "chandelier" || type == "ceiling-fan"

/** From the bottom to the top. */
internal fun List<Item>.layered() = partition { isRug(it.typeId) }.let { (rugs, rest) -> rugs.asReversed() + rest }

/** What a piece covers, from its middle: one rectangle, or two for an L, whose corner is at the top left. [foot] is the size of a foot. */
internal fun footprint(type: String, width: Double, height: Double, foot: Double = 1.0): List<Box> {
    val arm = minOf((L_SHAPED[type] ?: 0.0) * foot, width * 0.45, height * 0.45)
    if (arm <= 0) return listOf(Box(-width / 2, -height / 2, width, height))
    return listOf(Box(-width / 2, -height / 2, width, arm), Box(-width / 2, arm - height / 2, arm, height - arm))
}

/** A block of a piece in the 3D guide, in feet from the piece's middle; [round] is a post, [ball] a ball, and [clear] is glass. */
internal class Solid(val x: Double, val y: Double, val w: Double, val d: Double, val low: Double, val high: Double, val color: Int, val round: Boolean = false, val clear: Boolean = false, val ball: Boolean = false)

internal object Solids {
    /** Drawn for the usual ceiling. */
    private val HANGING = setOf("chandelier", "ceiling-fan")
    private const val FABRIC = 0x8F9AAB
    private const val CUSHION = 0xA9B2C0
    private const val WOOD = 0xA67C52
    private const val DARK_WOOD = 0x7A5A3E
    private const val LINEN = 0xF3EFE8
    private const val DUVET = 0xB9C4CF
    private const val WHITE = 0xF4F4F2
    private const val STEEL = 0xC3C8CD
    private const val DARK = 0x3A3D42
    private const val GLASS = 0xCFE3EA
    private const val SHADE = 0xF6E7C4
    private const val RUG = 0xC7B299
    private const val BRICK = 0x9C5F4A
    private const val FELT = 0x3F7A5A
    private const val BRASS = 0xB8954F
    private const val FLAME = 0xF0A04B
    private const val LEAF = 0x5F8A55
    private const val MIRROR = 0xDFE8EC
    private const val STONE = 0x9A958C
    private val BOOKS = listOf(0xA8574A, 0x55708C, 0xC09A4D, LINEN, LEAF)

    private val TALL = mapOf(
        "wardrobe" to 6.0, "fridge" to 5.8, "bookshelf" to 6.0, "tv-stand" to 1.8, "dresser" to 3.0, "filing-cabinet" to 4.0, "coffee-table" to 1.4, "floor-mat" to 0.05, "floor-plant" to 4.0, "bathtub" to 1.8, "shower" to 6.5,
        "queen-bed" to 2.0, "king-bed" to 2.0, "twin-bed" to 2.0, "nightstand" to 2.0, "sofa" to 2.6, "armchair" to 2.6, "dining-chair" to 3.0, "office-chair" to 3.0, "counter" to 3.0, "stove" to 3.0, "sink-kitchen" to 3.0,
        "dishwasher" to 3.0, "buffet" to 3.0, "sink-bath" to 2.8, "light-fixture" to 5.0, "towel-holder" to 3.0, "loveseat" to 2.6, "recliner" to 2.7, "ottoman" to 1.4, "full-bed" to 2.0, "crib" to 3.2, "bench" to 1.5,
        "floor-mirror" to 5.8, "china-cabinet" to 6.7, "kitchen-island" to 3.0, "wall-oven" to 7.0, "pantry" to 7.0, "washer" to 3.1, "dryer" to 3.1, "double-vanity" to 2.8, "bidet" to 1.3,
    )

    private fun color(type: String) = when (type) {
        "queen-bed", "king-bed", "twin-bed", "full-bed", "crib" -> 0xD8CDBF
        "sofa", "armchair", "dining-chair", "office-chair", "loveseat", "recliner", "ottoman", "bench" -> 0x8A94A6
        "coffee-table", "dining-table", "desk", "counter", "buffet", "nightstand", "tv-stand", "console-table", "vanity", "kitchen-island" -> 0x9C7A55
        "wardrobe", "dresser", "bookshelf", "fridge", "filing-cabinet", "dishwasher", "china-cabinet", "pantry", "wall-oven", "floor-mirror" -> 0x6F7480
        "toilet", "bathtub", "shower", "sink-bath", "sink-kitchen", "stove", "washer", "dryer", "double-vanity", "bidet" -> 0xE8EAED
        "floor-plant" -> 0x5F7D52
        Plan.STAIRS -> 0xC9B9A3
        else -> 0xA7ADB8
    }

    /**
     * @param open for looking in from above, where every piece shows its parts
     * @param climb how far up stairs go: null when no floor stands on this one
     */
    fun of(f: Floor.Piece, ceiling: Double = USUAL_CEILING, open: Boolean = false, climb: Double? = null): List<Solid> {
        // Their steps are under this floor: a dark opening.
        if (f.down) return listOf(Solid(0.0, 0.0, f.w, f.h, 0.0, 0.03, 0x3A352E))
        if (f.type == Plan.STAIRS) return stairs(f.w, f.h, climb ?: (ceiling * 0.95))
        val w = max(f.w, 0.2)
        val d = max(f.h, 0.2)
        val parts = shaped(f.type, w, d) ?: if (open) detailed(f.type, w, d) else return listOf(Solid(0.0, 0.0, w, d, 0.0, min(ceiling - 0.05, TALL[f.type] ?: 2.5), color(f.type)))
        // What hangs goes up and down with the ceiling, and what stands stays under it.
        val up = if (f.type in HANGING) ceiling - USUAL_CEILING else 0.0
        val by = if (f.type in HANGING) 1.0 else min(1.0, (ceiling - 0.05) / parts.maxOf { it.high })
        return if (up == 0.0 && by == 1.0) parts else parts.map { Solid(it.x, it.y, it.w, it.d, it.low * by + up, it.high * by + up, it.color, it.round, it.clear, it.ball) }
    }

    /** The same going down through the floor, the first one level with it. */
    fun stairsDown(w: Double, h: Double, depth: Double) = stairs(w, h, depth).let { up -> up.mapIndexed { i, s -> Solid(s.x, s.y, s.w, s.d, -depth, -depth * i / up.size, s.color) } }

    private fun stairs(w: Double, h: Double, climb: Double): List<Solid> {
        val along = w >= h
        val run = max(w, h)
        val steps = max(4, jsRound(run / (11 / 12.0)).toInt())
        val deep = run / steps
        return List(steps) { i ->
            // Up goes right, or to the top when it's the taller way, as the arrow on the plan does.
            val off = -run / 2 + deep * (i + 0.5)
            Solid(if (along) off else 0.0, if (along) 0.0 else -off, if (along) deep else w, if (along) h else deep, 0.0, (i + 1.0) / steps * climb, color(Plan.STAIRS))
        }
    }

    /** The pieces a plain block would misplace: L-shaped, round, flat on the floor or up at the ceiling. */
    private fun shaped(type: String, w: Double, d: Double): List<Solid>? {
        val x = w / 2
        val y = d / 2
        val parts = mutableListOf<Solid>()
        /** From corner to corner. */
        fun box(x0: Double, y0: Double, x1: Double, y1: Double, low: Double, high: Double, color: Int, clear: Boolean = false) {
            if (x1 - x0 > 0.01 && y1 - y0 > 0.01) parts += Solid((x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, low, high, color, clear = clear)
        }
        fun oval(at: Double, down: Double, across: Double, deep: Double, low: Double, high: Double, color: Int) { parts += Solid(at, down, across, deep, low, high, color, round = true) }
        fun post(at: Double, down: Double, across: Double, low: Double, high: Double, color: Int) = oval(at, down, across, across, low, high, color)
        fun legs(top: Double, size: Double) {
            for (a in listOf(-x + size, x - size)) for (b in listOf(-y + size, y - size)) box(a - size / 2, b - size / 2, a + size / 2, b + size / 2, 0.0, top, DARK_WOOD)
        }
        when (type) {
            "sectional" -> {
                val (across, down) = footprint(type, w, d)
                val arm = across.height
                val back = min(0.75, arm * 0.28)
                box(-x, -y, x, -y + arm, 0.25, 1.1, FABRIC)
                box(-x, -y + arm, -x + down.width, y, 0.25, 1.1, FABRIC)
                box(-x, -y, x, -y + back, 1.1, 2.7, FABRIC)
                box(-x, -y + back, -x + back, y, 1.1, 2.7, FABRIC)
                box(x - 0.5, -y + back, x, -y + arm, 1.1, 1.95, FABRIC)
                box(-x + back, y - 0.5, -x + down.width, y, 1.1, 1.95, FABRIC)
                box(-x + back, -y + back, -x + arm - 0.04, -y + arm - 0.04, 1.1, 1.5, CUSHION)
                val seats = max(1.0, jsRound((w - arm - 0.5) / 2.6)).toInt()
                val wide = (w - arm - 0.5) / seats
                for (i in 0 until seats) box(-x + arm + i * wide, -y + back, -x + arm + (i + 1) * wide - 0.04, -y + arm, 1.1, 1.5, CUSHION)
                box(-x + back, -y + arm, -x + down.width, y - 0.54, 1.1, 1.5, CUSHION)
            }
            "side-table" -> { oval(0.0, 0.0, w, d, 1.75, 1.9, WOOD); post(0.0, 0.0, 0.2, 0.0, 1.75, DARK_WOOD); oval(0.0, 0.0, w * 0.6, d * 0.6, 0.0, 0.1, DARK_WOOD) }
            "area-rug" -> { box(-x, -y, x, y, 0.01, 0.05, RUG); box(-x + 0.35, -y + 0.35, x - 0.35, y - 0.35, 0.05, 0.06, LINEN) }
            "round-rug" -> { oval(0.0, 0.0, w, d, 0.01, 0.05, RUG); oval(0.0, 0.0, w - 0.7, d - 0.7, 0.05, 0.06, LINEN) }
            "fireplace" -> {
                val open = w * 0.3
                box(-x, -y, -open, y, 0.0, 4.0, BRICK); box(open, -y, x, y, 0.0, 4.0, BRICK)
                box(-open, -y, open, y, 2.6, 4.0, BRICK); box(-open, -y, open, -y + 0.2, 0.0, 2.6, DARK)
                box(-x, -y, x, y, 4.0, 4.3, WHITE); box(-open * 0.7, -0.1, open * 0.7, 0.2, 0.05, 0.4, DARK_WOOD)
                for ((at, tall) in listOf(-0.4 to 1.0, 0.0 to 1.4, 0.35 to 0.9)) box(at * open - 0.12, -0.05, at * open + 0.12, 0.15, 0.4, tall, FLAME)
            }
            "piano" -> {
                val keys = y - d * 0.36
                box(-x, -y, x, keys, 0.0, 4.0, DARK); box(-x, keys, x, y, 2.0, 2.3, DARK)
                box(-x + 0.2, keys, x - 0.2, y - 0.1, 2.3, 2.38, WHITE)
                for (i in 0 until 14) if (i % 7 != 2 && i % 7 != 6) box(-x + 0.2 + (i + 0.8) * (w - 0.4) / 14, keys, -x + 0.2 + (i + 1.2) * (w - 0.4) / 14, keys + d * 0.18, 2.38, 2.44, DARK)
                for (a in listOf(-x, x - 0.2)) box(a, y - 0.2, a + 0.2, y, 0.0, 2.0, DARK)
            }
            "pool-table" -> {
                box(-x, -y, x, y, 2.0, 2.6, WOOD); box(-x + 0.35, -y + 0.35, x - 0.35, y - 0.35, 2.6, 2.64, FELT); legs(2.0, 0.45)
                for (a in listOf(-x + 0.35, 0.0, x - 0.35)) for (b in listOf(-y + 0.3, y - 0.3)) post(a, b, 0.35, 2.6, 2.66, DARK)
            }
            "bunk-bed" -> {
                for (z in listOf(1.0, 4.6)) {
                    box(-x, -y, x, y, z - 0.4, z, WOOD); box(-x + 0.15, -y + 0.2, x - 0.15, y - 0.15, z, z + 0.6, LINEN)
                    box(-x + 0.12, -y + d * 0.36, x - 0.12, y - 0.12, z + 0.1, z + 0.7, DUVET); box(-x + 0.4, -y + 0.35, x - 0.4, -y + 1.4, z + 0.6, z + 0.9, WHITE)
                }
                for (a in listOf(-x, x - 0.2)) for (b in listOf(-y, y - 0.2)) box(a, b, a + 0.2, b + 0.2, 0.0, if (b < 0) 6.0 else 5.8, WOOD)
                box(-x, -y, x, -y + 0.12, 4.6, 5.9, WOOD); box(-x, -y, -x + 0.1, y, 5.3, 5.6, WOOD); box(x - 0.1, -y, x, y * 0.4, 5.3, 5.6, WOOD)
                for (i in 0..5) (0.8 + i * 0.9).let { box(x - 0.12, y * 0.45, x, y - 0.2, it, it + 0.12, DARK_WOOD) }
            }
            "round-table" -> { oval(0.0, 0.0, w, d, 2.35, 2.5, WOOD); post(0.0, 0.0, 0.4, 0.1, 2.35, DARK_WOOD); oval(0.0, 0.0, w * 0.5, d * 0.5, 0.0, 0.1, DARK_WOOD) }
            "dining-set" -> {
                val tx = w * 0.4
                val ty = d * 0.27
                box(-tx, -ty, tx, ty, 2.35, 2.5, WOOD)
                for (a in listOf(-tx + 0.2, tx - 0.2)) for (b in listOf(-ty + 0.2, ty - 0.2)) box(a - 0.12, b - 0.12, a + 0.12, b + 0.12, 0.0, 2.35, DARK_WOOD)
                val s = minOf(0.7, w * 0.1, d * 0.11)
                for (a in listOf(-w * 0.26, 0.0, w * 0.26)) for (side in listOf(-1, 1)) {
                    val b = side * d * 0.385
                    box(a - s, b - s, a + s, b + s, 1.4, 1.55, WOOD)
                    box(a - s, if (side < 0) b - s else b + s - 0.12, a + s, if (side < 0) b - s + 0.12 else b + s, 1.55, 2.9, WOOD)
                    for (i in listOf(-1, 1)) for (j in listOf(-1, 1)) box(a + i * (s - 0.07) - 0.06, b + j * (s - 0.07) - 0.06, a + i * (s - 0.07) + 0.06, b + j * (s - 0.07) + 0.06, 0.0, 1.4, DARK_WOOD)
                }
            }
            "bar-stool" -> { oval(0.0, 0.0, w, d, 2.35, 2.6, DARK_WOOD); post(0.0, 0.0, 0.16, 0.1, 2.35, STEEL); oval(0.0, 0.0, w * 0.8, d * 0.8, 0.0, 0.1, STEEL) }
            "freestanding-tub" -> { oval(0.0, 0.0, w, d, 0.0, 1.9, WHITE); oval(0.0, 0.0, w - 0.4, d - 0.4, 1.9, 1.92, GLASS); post(0.0, -y + 0.5, 0.12, 1.9, 2.8, STEEL) }
            "walk-in-shower" -> {
                box(-x, -y, x, y, 0.0, 0.12, 0xB9BEC2); box(-x, y - 0.05, x * 0.3, y, 0.12, 6.6, GLASS, clear = true)
                box(-x + 0.6, -y, -x + 0.75, -y + 0.1, 3.0, 6.8, STEEL); post(-x + 0.68, -y + 0.45, 0.7, 6.7, 6.8, STEEL)
            }
            "floor-lamp" -> { oval(0.0, 0.0, w * 0.7, d * 0.7, 0.0, 0.1, BRASS); post(0.0, 0.0, 0.1, 0.1, 4.7, BRASS); oval(0.0, 0.0, w, d, 4.6, 5.6, SHADE) }
            "chandelier" -> {
                post(0.0, 0.0, 0.08, 6.4, 8.4, BRASS); post(0.0, 0.0, 0.5, 6.1, 6.5, BRASS)
                box(-x * 0.8, -0.05, x * 0.8, 0.05, 6.2, 6.3, BRASS); box(-0.05, -y * 0.8, 0.05, y * 0.8, 6.2, 6.3, BRASS)
                for ((a, b) in listOf(1 to 0, -1 to 0, 0 to 1, 0 to -1)) post(a * x * 0.78, b * y * 0.78, min(w, d) * 0.18, 6.3, 6.8, SHADE)
            }
            "ceiling-fan" -> {
                post(0.0, 0.0, 0.12, 7.6, 8.4, STEEL); post(0.0, 0.0, min(w, d) * 0.18, 7.2, 7.6, STEEL)
                box(-x, -d * 0.07, x, d * 0.07, 7.4, 7.46, WOOD); box(-w * 0.07, -y, w * 0.07, y, 7.4, 7.46, WOOD)
            }
            "corner-desk" -> {
                val (across, down) = footprint(type, w, d)
                for (r in listOf(across, down)) box(r.x, r.y, r.right, r.bottom, 2.3, 2.45, WOOD)
                for ((a, b) in listOf(-x to -y, x - 0.2 to -y, x - 0.2 to -y + across.height - 0.2, -x to y - 0.2, -x + down.width - 0.2 to y - 0.2)) box(a, b, a + 0.2, b + 0.2, 0.0, 2.3, DARK_WOOD)
                box(-x + 0.3, -y + 0.25, -x + min(2.0, w * 0.4), -y + 0.35, 2.8, 3.95, DARK); box(-x + 0.6, -y + 0.2, -x + min(1.5, w * 0.35), -y + 0.5, 2.45, 2.8, DARK)
            }
            "conference-table" -> {
                val end = min(w * 0.4, d)
                box(-x + end / 2, -y, x - end / 2, y, 2.35, 2.5, WOOD)
                for (s in listOf(-1, 1)) { oval(s * (x - end / 2), 0.0, end, d, 2.35, 2.5, WOOD); box(s * x * 0.5 - 0.3, -y * 0.6, s * x * 0.5 + 0.3, y * 0.6, 0.0, 2.35, DARK_WOOD) }
            }
            else -> return null
        }
        return parts
    }

    /** The rest of it, for looking in from above: what's a plain block in the pictures of a room. */
    private fun detailed(type: String, w: Double, d: Double): List<Solid> {
        val x = w / 2
        val y = d / 2
        val parts = mutableListOf<Solid>()
        /** From corner to corner. */
        fun box(x0: Double, y0: Double, x1: Double, y1: Double, low: Double, high: Double, color: Int, clear: Boolean = false) {
            if (x1 - x0 > 0.01 && y1 - y0 > 0.01) parts += Solid((x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, low, high, color, clear = clear)
        }
        fun oval(at: Double, down: Double, across: Double, deep: Double, low: Double, high: Double, color: Int) { parts += Solid(at, down, across, deep, low, high, color, round = true) }
        fun post(at: Double, down: Double, across: Double, low: Double, high: Double, color: Int) = oval(at, down, across, across, low, high, color)
        fun legs(top: Double, size: Double = 0.2) {
            for (a in listOf(-x + size, x - size)) for (b in listOf(-y + size, y - size)) box(a - size / 2, b - size / 2, a + size / 2, b + size / 2, 0.0, top, DARK_WOOD)
        }
        /** A cabinet, with its doors or drawers standing a little proud of the front. */
        fun cabinet(height: Double, rows: Int, cols: Int, body: Int, front: Int) {
            box(-x, -y, x, y - 0.06, 0.0, height, body)
            val gap = 0.06
            val wide = w / cols
            val tall = (height - 0.2) / rows
            for (c in 0 until cols) for (r in 0 until rows) box(-x + c * wide + gap / 2, y - 0.06, -x + (c + 1) * wide - gap / 2, y, 0.15 + r * tall + gap / 2, 0.15 + (r + 1) * tall - gap / 2, front)
        }
        fun basin(at: Double, across: Double, deep: Double, top: Double) {
            box(at - across / 2, -deep / 2 + 0.05, at + across / 2, deep / 2 + 0.05, top, top + 0.02, STEEL)
            post(at, -deep / 2 - 0.12, 0.12, top, top + 0.8, STEEL)
        }
        when (type) {
            "sofa", "loveseat", "recliner", "armchair" -> {
                val arm = min(0.55, w * 0.18)
                val back = min(0.75, d * 0.28)
                val seats = if (w > 4) 2 else 1
                box(-x, -y, x, y, 0.25, 1.1, FABRIC)
                box(-x, -y, x, -y + back, 1.1, 2.7, FABRIC)
                for (s in listOf(-1, 1)) box(min(s * x, s * (x - arm)), -y + back, max(s * x, s * (x - arm)), y, 1.1, 1.95, FABRIC)
                val wide = (w - arm * 2) / seats
                for (i in 0 until seats) box(-x + arm + i * wide + 0.04, -y + back, -x + arm + (i + 1) * wide - 0.04, y, 1.1, 1.5, CUSHION)
            }
            "queen-bed", "king-bed", "twin-bed", "full-bed" -> {
                val pillows = if (type == "twin-bed") 1 else 2
                val wide = w / pillows
                box(-x, -y, x, -y + 0.25, 0.0, 3.6, WOOD); box(-x, -y + 0.25, x, y, 0.3, 1.0, WOOD)
                box(-x + 0.1, -y + 0.25, x - 0.1, y - 0.1, 1.0, 1.8, LINEN); box(-x + 0.05, -y + d * 0.36, x - 0.05, y - 0.05, 1.2, 1.95, DUVET)
                for (i in 0 until pillows) box(-x + i * wide + 0.3, -y + 0.4, -x + (i + 1) * wide - 0.3, -y + 1.6, 1.8, 2.2, WHITE)
            }
            "coffee-table" -> { box(-x, -y, x, y, 1.25, 1.4, WOOD); legs(1.25) }
            "dining-table" -> { box(-x, -y, x, y, 2.35, 2.5, WOOD); legs(2.35, 0.25) }
            "desk" -> {
                box(-x, -y, x, y, 2.3, 2.45, WOOD); legs(2.3)
                box(-x, -y + 0.2, -x + w * 0.28, y - 0.05, 0.3, 2.3, DARK_WOOD)
                box(-0.9, -y + 0.35, 0.9, -y + 0.45, 2.8, 3.95, DARK) // monitor
                box(-0.3, -y + 0.3, 0.3, -y + 0.7, 2.45, 2.5, DARK); post(0.0, -y + 0.5, 0.12, 2.45, 3.0, DARK)
                box(-0.6, 0.0, 0.6, 0.4, 2.45, 2.5, DARK)
            }
            "dining-chair" -> { box(-x, -y, x, y, 1.4, 1.55, WOOD); legs(1.4, 0.14); box(-x, -y, x, -y + 0.14, 1.55, 3.0, WOOD) }
            "office-chair" -> {
                post(0.0, 0.0, min(w, d) * 0.75, 0.1, 0.25, DARK); post(0.0, 0.0, 0.2, 0.25, 1.5, DARK)
                box(-x * 0.8, -y * 0.6, x * 0.8, y * 0.8, 1.5, 1.8, DARK); box(-x * 0.75, -y * 0.8, x * 0.75, -y * 0.6, 1.9, 3.4, DARK)
            }
            "bookshelf" -> {
                box(-x, -y, x, -y + 0.06, 0.0, 6.0, DARK_WOOD)
                for (a in listOf(-x, x - 0.1)) box(a, -y, a + 0.1, y, 0.0, 6.0, WOOD)
                for (s in 0..5) {
                    val z = min(s * 1.18, 5.9)
                    box(-x, -y, x, y, z, z + 0.1, WOOD)
                    if (s == 5) continue
                    val count = max(2, (w * 1.6).toInt())
                    val each = (w - 0.4) / count
                    for (i in 0 until count) if ((i + s) % 4 != 3) box(-x + 0.2 + i * each, -y + 0.1, -x + 0.2 + (i + 0.85) * each, y - 0.15, z + 0.1, z + 0.72 + ((i * 7 + s * 3) % 3) * 0.1, BOOKS[(i + s * 2) % BOOKS.size])
                }
            }
            "tv-stand" -> {
                cabinet(1.6, 1, 3, DARK_WOOD, WOOD)
                box(-x * 0.8, -0.06, x * 0.8, 0.06, 1.8, 1.8 + w * 0.45, DARK); box(-0.5, -0.25, 0.5, 0.25, 1.6, 1.65, DARK); post(0.0, 0.0, 0.15, 1.6, 1.9, DARK)
            }
            "nightstand" -> cabinet(1.9, 2, 1, DARK_WOOD, WOOD)
            "dresser" -> cabinet(3.0, 3, 2, DARK_WOOD, WOOD)
            "buffet" -> cabinet(2.9, 1, 3, DARK_WOOD, WOOD)
            "wardrobe" -> cabinet(6.6, 1, 2, DARK_WOOD, WOOD)
            "filing-cabinet" -> cabinet(4.0, 3, 1, 0x8B9197, STEEL)
            "fridge" -> { box(-x, -y, x, y - 0.15, 0.0, 5.8, STEEL); box(-x, y - 0.15, x, y, 0.1, 2.0, WHITE); box(-x, y - 0.15, x, y, 2.06, 5.8, WHITE) }
            "dishwasher" -> { cabinet(2.85, 1, 1, STEEL, WHITE); box(-x, -y, x, y, 2.85, 3.0, LINEN) }
            "counter" -> { cabinet(2.85, 1, max(1, jsRound(w / 2).toInt()), LINEN, WHITE); box(-x, -y, x, y, 2.85, 3.0, STONE) }
            "stove" -> {
                box(-x, -y, x, y - 0.08, 0.0, 2.95, STEEL); box(-x + 0.1, y - 0.08, x - 0.1, y, 0.5, 2.3, DARK); box(-x, -y, x, y - 0.08, 2.95, 3.0, DARK)
                for (a in listOf(-x / 2, x / 2)) for (b in listOf(-y / 2, y / 2.5)) post(a, b, min(w, d) * 0.28, 3.0, 3.04, 0x6B6F75)
                box(-x, -y, x, -y + 0.15, 3.0, 3.5, STEEL)
            }
            "sink-kitchen" -> { cabinet(2.85, 1, 2, LINEN, WHITE); box(-x, -y, x, y, 2.85, 3.0, STONE); basin(0.0, w * 0.7, d * 0.6, 3.0) }
            "sink-bath" -> { cabinet(2.6, 1, 2, LINEN, WHITE); box(-x, -y, x, y, 2.6, 2.8, WHITE); basin(0.0, w * 0.6, d * 0.55, 2.8) }
            "toilet" -> { box(-x * 0.9, -y, x * 0.9, -y + 0.65, 1.2, 2.6, WHITE); box(-x * 0.5, -y + 0.4, x * 0.5, y * 0.5, 0.0, 1.2, WHITE); oval(0.0, y * 0.25, w * 0.92, d * 0.72, 1.1, 1.4, WHITE) }
            "bathtub" -> {
                val rim = 0.25
                box(-x, -y, x, -y + rim, 0.0, 1.8, WHITE); box(-x, y - rim, x, y, 0.0, 1.8, WHITE)
                box(-x, -y + rim, -x + rim, y - rim, 0.0, 1.8, WHITE); box(x - rim, -y + rim, x, y - rim, 0.0, 1.8, WHITE)
                box(-x + rim, -y + rim, x - rim, y - rim, 0.0, 0.5, 0xE3E8EA); post(0.0, -y + rim / 2, 0.14, 1.8, 2.4, STEEL)
            }
            "shower" -> {
                box(-x, -y, x, y, 0.0, 0.25, WHITE); box(-x, y - 0.05, x, y, 0.25, 6.5, GLASS, clear = true); box(x - 0.05, -y, x, y - 0.05, 0.25, 6.5, GLASS, clear = true)
                box(-x, -0.3, -x + 0.15, 0.3, 0.25, 6.6, STEEL); post(-x + 0.6, 0.0, 0.7, 6.4, 6.5, STEEL)
            }
            "towel-holder" -> { box(-x, -y, x, -y + 0.08, 3.9, 4.1, STEEL); box(-x + 0.15, -y + 0.08, x - 0.15, -y + 0.2, 2.4, 4.05, LINEN) }
            "floor-mat" -> box(-x, -y, x, y, 0.01, 0.07, RUG)
            "floor-plant" -> { post(0.0, 0.0, min(w, d) * 0.6, 0.0, 1.2, 0xB5654A); parts += Solid(0.0, 0.0, w, d, 1.2, 4.0, LEAF, ball = true) }
            "light-fixture" -> { post(0.0, 0.0, min(w, d) * 0.7, 0.0, 0.1, DARK); post(0.0, 0.0, 0.1, 0.1, 4.6, DARK); post(0.0, 0.0, min(w, d), 4.4, 5.4, SHADE) }
            "ottoman" -> { box(-x, -y, x, y, 0.3, 1.4, CUSHION); legs(0.3, 0.15) }
            "console-table" -> { box(-x, -y, x, y, 2.3, 2.5, WOOD); box(-x + 0.2, -y + 0.1, x - 0.2, y - 0.1, 0.5, 0.6, WOOD); legs(2.3, 0.18) }
            "crib" -> {
                box(-x, -y, x, y, 1.0, 1.15, WHITE); box(-x + 0.12, -y + 0.12, x - 0.12, y - 0.12, 1.15, 1.6, LINEN)
                for (b in listOf(-y, y - 0.1)) box(-x, b, x, b + 0.1, 0.0, if (b < 0) 3.4 else 3.0, WHITE)
                for (a in listOf(-x, x - 0.08)) {
                    box(a, -y, a + 0.08, y, 2.8, 2.95, WHITE)
                    var b = -y + 0.35
                    while (b < y - 0.2) { box(a, b, a + 0.08, b + 0.08, 1.0, 2.8, WHITE); b += 0.35 }
                }
            }
            "vanity" -> {
                box(-x, -y, x, y, 2.3, 2.45, WHITE)
                for ((a, b) in listOf(-x to -x + w * 0.3, x - w * 0.3 to x)) box(a, -y, b, y - 0.05, 0.2, 2.3, LINEN)
                box(-w * 0.27, -y, w * 0.27, -y + 0.1, 2.6, 5.0, BRASS); box(-w * 0.24, -y + 0.1, w * 0.24, -y + 0.13, 2.7, 4.9, MIRROR)
            }
            "bench" -> { box(-x, -y, x, y, 1.1, 1.5, CUSHION); legs(1.1) }
            "floor-mirror" -> { box(-x, -y, x, 0.0, 0.0, 5.8, DARK_WOOD); box(-x + 0.15, 0.0, x - 0.15, min(0.03, y), 0.2, 5.6, MIRROR) }
            "china-cabinet" -> {
                cabinet(2.8, 1, 2, DARK_WOOD, WOOD)
                box(-x, -y, x, -y + 0.08, 2.8, 6.6, DARK_WOOD); box(-x, -y, x, y - 0.1, 6.5, 6.7, WOOD)
                for (a in listOf(-x, x - 0.12)) box(a, -y, a + 0.12, y - 0.1, 2.8, 6.5, WOOD)
                for (z in listOf(4.0, 5.2)) {
                    box(-x + 0.12, -y + 0.08, x - 0.12, y - 0.2, z, z + 0.06, WOOD)
                    for (a in listOf(-0.5, 0.0, 0.5)) post(a * x, -y * 0.2, min(0.5, d * 0.35), z + 0.06, z + 0.4, WHITE)
                }
                box(-x + 0.12, y - 0.14, x - 0.12, y - 0.1, 2.9, 6.5, GLASS, clear = true)
            }
            "kitchen-island" -> { box(-x + 0.1, -y + 0.1, x - 0.1, y - d * 0.25, 0.0, 2.85, LINEN); box(-x, -y, x, y, 2.85, 3.05, WHITE) }
            "wall-oven" -> {
                box(-x, -y, x, y - 0.08, 0.0, 7.0, WHITE)
                for ((a, b) in listOf(2.2 to 4.0, 4.2 to 5.4)) { box(-x + 0.12, y - 0.08, x - 0.12, y, a, b, DARK); box(-x + 0.3, y - 0.03, x - 0.3, y, b - 0.25, b - 0.15, STEEL) }
            }
            "pantry" -> cabinet(7.0, 1, 2, LINEN, WHITE)
            "washer", "dryer" -> {
                box(-x, -y, x, y - 0.08, 0.0, 3.1, WHITE); box(-x, y - 0.08, x, y, 2.6, 3.1, STEEL)
                box(-w * 0.32, y - 0.08, w * 0.32, y, 0.6, 2.3, if (type == "washer") DARK else STEEL); box(-w * 0.24, y - 0.04, w * 0.24, y, 0.85, 2.05, GLASS)
            }
            "double-vanity" -> {
                cabinet(2.6, 1, 4, LINEN, WHITE); box(-x, -y, x, y, 2.6, 2.8, WHITE)
                for (a in listOf(-w * 0.24, w * 0.24)) basin(a, w * 0.3, d * 0.55, 2.8)
            }
            "bidet" -> { box(-x * 0.8, -y, x * 0.8, 0.0, 0.0, 1.1, WHITE); oval(0.0, y * 0.1, w * 0.9, d * 0.8, 0.9, 1.3, WHITE); post(0.0, -y + 0.25, 0.12, 1.1, 1.7, STEEL) }
            else -> box(-x, -y, x, y, 0.0, 2.5, 0xA7ADB8)
        }
        return parts
    }
}
