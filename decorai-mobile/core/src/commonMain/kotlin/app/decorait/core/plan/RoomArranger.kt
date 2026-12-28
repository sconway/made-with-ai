package app.decorait.core.plan

import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

private val BEDS = setOf("queen-bed", "king-bed", "twin-bed", "full-bed", "bunk-bed")
private val SOFAS = setOf("sofa", "loveseat", "sectional")
private val DESKS = setOf("desk", "corner-desk")
private val SEATING = SOFAS + setOf("armchair", "recliner")

/** What stands at or beside what. */
private val PARTNERS = mapOf(
    "nightstand" to BEDS, "coffee-table" to SOFAS, "ottoman" to SEATING, "side-table" to SEATING, "office-chair" to DESKS + "conference-table",
    "dining-chair" to DESKS + setOf("dining-table", "round-table", "conference-table", "dining-set"), "bar-stool" to setOf("kitchen-island", "counter"),
)
private val SEATS = setOf("office-chair", "dining-chair", "bar-stool")
/** Plumbed in, wired in or built in. */
private val FIXED = setOf(
    Plan.STAIRS, "fireplace", "toilet", "bathtub", "shower", "sink-bath", "towel-holder", "double-vanity", "freestanding-tub", "walk-in-shower", "bidet",
    "fridge", "stove", "sink-kitchen", "dishwasher", "counter", "kitchen-island", "wall-oven", "pantry", "washer", "dryer",
)
/** Tall enough to cover a window. */
private val TALL = setOf("bookshelf", "wardrobe", "china-cabinet", "bunk-bed", "floor-mirror", "tv-stand")
/** What stands with its back, or the head of a bed, to a wall. */
private val BACKED = BEDS + SOFAS + setOf("dresser", "wardrobe", "bookshelf", "tv-stand", "buffet", "china-cabinet", "piano")
private const val BACK_OUT = 3
private val ALONG = listOf(0.5, 0.0, 1.0, 0.25, 0.75, 0.125, 0.875, 0.375, 0.625)
private const val HAIR = 1e-6
/** What a rug is laid for, those it goes with first. */
private val ON_RUGS = listOf(BEDS + SOFAS + setOf("dining-table", "round-table", "conference-table", "dining-set"), DESKS + setOf("coffee-table", "armchair", "recliner"))
/** Half feet a rug can be slid by, the shortest way first. */
private val SLIDES = (0 until 169).map { it % 13 - 6 to it / 13 - 6 }.sortedBy { (x, y) -> x * x + y * y }
private const val PASSES = 5
private const val PER_FOOT = 0.02

private fun partners(a: String, b: String) = b in PARTNERS[a].orEmpty()
/** Whether one of two pieces is meant to be right by the other. */
internal fun belongTogether(a: String, b: String) = partners(a, b) || partners(b, a)
/** Whether one is a seat that's pushed in under the other. */
internal fun tucksUnder(a: String, b: String) = belongTogether(a, b) && (a in SEATS || b in SEATS)

/** A place in a piece's own directions, from its middle, on the plan. */
private fun Item.from(x: Double, y: Double): Pt {
    val a = rotation * PI / 180
    return Pt(middle.x + x * cos(a) - y * sin(a), middle.y + x * sin(a) + y * cos(a))
}
private fun Item.standing(at: Pt, turned: Double) = Item(id, typeId, name, at.x - width / 2, at.y - height / 2, width, height, ((jsRound(turned * 1e6) / 1e6) % 360 + 360) % 360)

private fun Item.boxes() = footprint(typeId, width, height, SCALE).map { r -> Box.around(listOf(from(r.x, r.y), from(r.right, r.y), from(r.right, r.bottom), from(r.x, r.bottom)))!! }

/** The space between two pieces; under 0 if they overlap. */
private fun gapOf(a: Item, b: Item) = a.boxes().minOf { p ->
    b.boxes().minOf { q ->
        val x = max(p.x - q.right, q.x - p.right)
        val y = max(p.y - q.bottom, q.y - p.bottom)
        if (x > 0 && y > 0) distance(x, y, 0.0, 0.0) else max(x, y)
    }
}

/** How far a piece is from the one it's meant to be by, or null if it isn't: a nightstand is by the head of a bed, and a coffee table before a sofa. */
internal fun gapToPartner(f: Item, g: Item): Double? {
    if (!partners(f.typeId, g.typeId)) return null
    val a = g.rotation * PI / 180
    val ahead = (g.middle.x - f.middle.x) * sin(a) + (f.middle.y - g.middle.y) * cos(a)
    if (f.typeId == "nightstand" && ahead > -HAIR || f.typeId == "coffee-table" && ahead < HAIR) return null
    return gapOf(f, g).takeIf { it < 2 * SCALE && (it > -HAIR || f.typeId in SEATS) }
}

/**
 * A better way to stand the furniture in a room (the web app's src/arrangeRoom.js):
 * what's in a bad place is moved, together with what belongs to it, and the rest
 * is left where it is. [judge] says how much is wrong with an arrangement.
 */
internal class RoomArranger(
    private val items: List<Item>, private val sides: List<Side>, private val points: List<Pt>, private val doors: List<Pt>, private val windows: List<Pt>,
    private val margin: Double, private val judge: (List<Item>) -> Double, private val inWall: (Item) -> Boolean,
) {
    /** A straight wall, [long] from [a] along [u], with [n] into the room. */
    class Side(val a: Pt, val u: Pt, val n: Pt, val long: Double)
    private class Group(val ids: List<String>, val fixed: Boolean = false)

    private val was = items.associateBy { it.id }

    private fun partnerOf(f: Item, list: List<Item>): Item? {
        var best: Item? = null
        var least = Double.POSITIVE_INFINITY
        for (g in list) {
            val gap = (if (g.id == f.id) null else gapToPartner(f, g)) ?: continue
            if (gap < least - HAIR) { best = g; least = gap }
        }
        return best
    }

    private fun order(list: List<Item>) = list.sortedWith(compareBy<Item> { if (it.typeId in BEDS) 0 else 1 }.thenByDescending { it.width * it.height })

    /** What moves as one, by its ids, the piece the rest goes with first. */
    private fun groups(list: List<Item>): List<Group> {
        val by = list.associate { it.id to partnerOf(it, list)?.id }
        return order(list).filter { by[it.id] == null }.map { f -> Group(listOf(f.id) + list.filter { by[it.id] == f.id }.map { it.id }, f.typeId in FIXED) }
    }

    /** Whether a piece's back is to a straight wall, and close to it. */
    private fun backed(f: Item): Boolean {
        val p = f.from(0.0, -f.height / 2)
        val m = f.middle
        return sides.any { w ->
            val along = (p.x - w.a.x) * w.u.x + (p.y - w.a.y) * w.u.y
            val off = (p.x - w.a.x) * w.n.x + (p.y - w.a.y) * w.n.y
            ((m.x - p.x) * w.n.x + (m.y - p.y) * w.n.y) / (f.height / 2) > 0.7 && along > -HAIR && along < w.long + HAIR && off > -HAIR && off < 1.5 * SCALE + HAIR
        }
    }

    private fun cost(list: List<Item>): Double {
        var sum = judge(list)
        for (f in list) {
            val m = f.middle
            sum += distance(m, was.getValue(f.id).middle) / SCALE * PER_FOOT
            if (f.typeId in BACKED && !backed(f)) sum += BACK_OUT
            if (f.typeId in TALL && windows.any { w -> f.cornersAround().any { distance(it, w) < 1.5 * SCALE } || distance(m, w) < 1.5 * SCALE }) sum += 1
            if (f.typeId != "nightstand" && f.typeId in PARTNERS && list.any { partners(f.typeId, it.typeId) } && partnerOf(f, list) == null) sum += 0.75
            val sofa = (if (f.typeId == "tv-stand") list.find { it.typeId in SOFAS } else null) ?: continue
            val s = sofa.middle
            val ahead = sofa.from(0.0, 1.0)
            if (((ahead.x - s.x) * (m.x - s.x) + (ahead.y - s.y) * (m.y - s.y)) / distance(m, s).let { if (it == 0.0) 1.0 else it } < 0.8) sum += 1
        }
        return sum
    }

    private fun fits(moved: List<Item>, others: List<Item>) = moved.all { f ->
        f.cornersAround().all { inside(it, points) } && doors.none { distance(f.middle, it) < 3 * SCALE - HAIR } && !inWall(f) && others.all { gapOf(f, it) > 0.04 * SCALE }
    }

    /** Places to try for a piece: its back to each wall, turned where it is, and by what it belongs to. */
    private fun places(f: Item, list: List<Item>): List<Pair<Pt, Double>> {
        val found = mutableListOf<Pair<Pt, Double>>()
        val sofa = if (f.typeId == "tv-stand") list.find { it.typeId in SOFAS } else null
        for (w in sides) {
            val low = margin + f.width / 2
            val high = w.long - low
            if (high < low) continue
            val spots = ALONG.map { low + (high - low) * it } + listOfNotNull(sofa?.middle?.let { s -> min(high, max(low, (s.x - w.a.x) * w.u.x + (s.y - w.a.y) * w.u.y)) })
            val off = margin + f.height / 2
            val turn = atan2(-w.n.x, w.n.y) * 180 / PI
            for (t in spots) found += Pt(w.a.x + w.u.x * t + w.n.x * off, w.a.y + w.u.y * t + w.n.y * off) to turn
        }
        for (turn in listOf(90, 180, 270)) found += f.middle to f.rotation + turn
        for (g in list) if (g.id != f.id && partners(f.typeId, g.typeId)) found += placesBy(f, g)
        return found
    }

    /** Where a piece goes by the one it belongs to: beside a bed, in front of a sofa, or at a desk. */
    private fun placesBy(f: Item, g: Item): List<Pair<Pt, Double>> = when (f.typeId) {
        "nightstand" -> listOf(-1, 1).map { g.from(it * (g.width / 2 + 0.25 * SCALE + f.width / 2), (f.height - g.height) / 2) to g.rotation }
        in SEATS -> listOf(g.from(0.0, g.height / 2 + 0.1 * SCALE + f.height / 2) to g.rotation + 180)
        else -> listOf(g.from(0.0, g.height / 2 + 1.5 * SCALE + f.height / 2) to g.rotation)
    }

    /** Everything with what it belongs to, wherever that is, so that they're moved together. */
    private fun gathered(): List<Item> {
        var list = items
        for (f in order(items)) {
            if (partnerOf(f, list) != null) continue
            val now = list
            val near = now.filter { it.id != f.id && it.typeId !in FIXED && partners(f.typeId, it.typeId) }.firstNotNullOfOrNull { g ->
                placesBy(f, g).map { (at, turn) -> f.standing(at, turn) }.find { there -> now.all { o -> o.id == f.id || o.id == g.id || partnerOf(o, now)?.id != g.id || gapOf(there, o) > 0 } }
            }
            if (near != null) list = list.with(listOf(near))
        }
        return list
    }

    /** The best place for a group among [rest], if there's one that costs less than [limit]. */
    private fun bestFor(group: Group, list: List<Item>, rest: List<Item>, limit: Double): List<Item>? {
        val members = group.ids.map { id -> list.first { it.id == id } }
        val first = members[0]
        val m = first.middle
        var most = limit
        var best: List<Item>? = null
        for ((at, rotation) in places(first, rest)) {
            val turn = (rotation - first.rotation) * PI / 180
            val moved = members.map { f ->
                val x = f.middle.x - m.x
                val y = f.middle.y - m.y
                f.standing(Pt(at.x + x * cos(turn) - y * sin(turn), at.y + x * sin(turn) + y * cos(turn)), f.rotation + rotation - first.rotation)
            }
            if (!fits(moved, rest)) continue
            val now = (rest + moved).associateBy { it.id }
            val sum = cost(items.mapNotNull { now[it.id] })
            if (sum < most - HAIR) { best = moved; most = sum }
        }
        return best
    }

    private fun List<Item>.with(moved: List<Item>) = map { f -> moved.find { it.id == f.id } ?: f }

    private fun improved(from: List<Item>): List<Item> {
        var list = from
        repeat(PASSES) {
            var any = false
            for (group in groups(list)) {
                if (group.fixed) continue
                val moved = bestFor(group, list, list.filter { it.id !in group.ids }, cost(list)) ?: continue
                list = list.with(moved)
                any = true
            }
            if (!any) return list
        }
        return list
    }

    /** All of them, moved or not. */
    fun arrange(): List<Item> {
        // From how it is, and from an empty room, in case it's all in its own way.
        val kept = improved(items)
        val together = gathered()
        val groups = groups(together)
        var filled = items.filter { f -> groups.any { it.fixed && f.id in it.ids } }
        for (group in groups) {
            if (group.fixed) continue
            // As one if there's room, or else each where it can go.
            for (one in listOf(group) + group.ids.map { Group(listOf(it)) }) {
                if (one.ids.any { id -> filled.any { it.id == id } }) continue
                filled = filled + (bestFor(one, together, filled, Double.POSITIVE_INFINITY) ?: if (one === group) emptyList() else listOf(was.getValue(one.ids[0])))
            }
        }
        val anew = improved(items.map { f -> filled.first { it.id == f.id } })
        return if (cost(anew) < cost(kept) - HAIR) anew else kept
    }
}

/**
 * Large rugs, moved with what stands on them (the web's moveRugs): each keeps its
 * place under or by its bed, sofa or table, slid or turned if there's a wall in the
 * way. One with nothing on it, or nowhere to go, stays.
 */
internal fun moveRugs(rugs: List<Item>, before: List<Item>, after: List<Item>, points: List<Pt>, inWall: (Item) -> Boolean): List<Item> {
    fun hostOf(rug: Item): Item? {
        for (types in ON_RUGS) {
            var best: Item? = null
            var least = SCALE
            for (f in before) {
                val gap = if (f.typeId in types) gapOf(rug, f) else continue
                if (gap < least - HAIR) { best = f; least = gap }
            }
            if (best != null) return best
        }
        return null
    }
    val moves = rugs.associate { rug ->
        val was = hostOf(rug)
        val now = was?.let { w -> after.find { it.id == w.id } }
        rug.id to if (was != null && now != null && (now.x != was.x || now.y != was.y || now.rotation != was.rotation)) was to now else null
    }
    val laid = rugs.filter { moves[it.id] == null }.toMutableList()
    for (rug in rugs) {
        val (was, now) = moves[rug.id] ?: continue
        val a = was.rotation * PI / 180
        val dx = rug.middle.x - was.middle.x
        val dy = rug.middle.y - was.middle.y
        val x = dx * cos(a) + dy * sin(a)
        val y = dy * cos(a) - dx * sin(a)
        val near = max(0.0, gapOf(rug, was)) + HAIR
        fun fits(r: Item): Boolean {
            // Right at a wall is clear of it, however the numbers round.
            val inner = Item(r.id, r.typeId, r.name, r.x + 0.01, r.y + 0.01, r.width - 0.02, r.height - 0.02, r.rotation)
            return inner.cornersAround().all { inside(it, points) } && !inWall(inner) && gapOf(r, now) <= near &&
                laid.all { l -> gapOf(r, l) > -HAIR || gapOf(rug, rugs.first { it.id == l.id }) <= -HAIR }
        }
        val there = listOf(0, 90).firstNotNullOfOrNull { turn ->
            SLIDES.firstNotNullOfOrNull { (i, j) -> rug.standing(now.from(x + i * SCALE / 2, y + j * SCALE / 2), rug.rotation + now.rotation - was.rotation + turn).takeIf(::fits) }
        }
        laid += there ?: rug
    }
    return rugs.map { r -> laid.first { it.id == r.id } }
}
