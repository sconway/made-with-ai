package app.decorait.core.plan

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.tan

/**
 * What of a room is in the picture from a view, and where: not what's behind the
 * camera, round a corner, or hidden by something in front of it (seenFrom in the
 * web app's src/room3d/scene.js).
 */
internal class RoomSight(private val floor: Floor, private val room: Floor.Space, private val view: RoomView) {
    /** [x] is across the picture and [back] how far into the room, both 0 to 1; [cut] is off by the picture's edge. */
    class Seen(val piece: Floor.Piece, val x: Double, val back: Double, val cut: Boolean)
    class Sight(val pieces: List<Seen>, val doors: List<RoomFacts.Door>, val windows: List<RoomFacts.Door>)
    private class Hits(var dots: Int = 0, var x: Double = 0.0, var cut: Boolean = false)

    private val eye = V(view.at.x, view.at.y, RoomGuide.EYE)
    private val long = distance(view.at, view.look).let { if (it == 0.0) 1.0 else it }
    private val ahead = V((view.look.x - view.at.x) / long, (view.look.y - view.at.y) / long, 0.0)
    private val wide = tan(view.fov * PI / 360)

    fun seen(facts: RoomFacts): Sight {
        val (whose, faces) = RoomGuide(floor, room, view, ACROSS, DOWN).look()
        val hits = LinkedHashMap<Floor.Piece, Hits>()
        // Across and then down, as the web looks: from the left there is from the right here.
        for (i in ACROSS - 1 downTo 0) for (j in 0 until DOWN) hits.getOrPut(whose[j * ACROSS + i] ?: continue) { Hits() }.apply {
            dots += 1
            x += (i + 0.5) / ACROSS
            cut = cut || i == 0 || i == ACROSS - 1
        }
        fun into(p: Pt) = (p.x - view.at.x) * ahead.x + (p.y - view.at.y) * ahead.y
        val deepest = max(1.0, room.points.maxOf(::into))
        return Sight(
            hits.filter { (f, h) -> h.dots >= ENOUGH && inside(Pt(f.x, f.y), room.points) }.map { (f, h) -> Seen(f, h.x / h.dots, into(Pt(f.x, f.y)) / deepest, h.cut) },
            facts.doors.filter { inView(it, faces) }, facts.windows.filter { inView(it, faces) },
        )
    }

    private fun inView(o: RoomFacts.Door, faces: List<RoomGuide.Face>): Boolean {
        val off = max(0.25, o.wall) / 2 + 0.1
        val side = if (inside(Pt(o.center.x - o.uy * (off + 0.2), o.center.y + o.ux * (off + 0.2)), room.points)) off else -off
        val low = if (o.hole.type == "window") RoomGuide.SILL else 0.0
        val tall = RoomGuide.head(o.hole.type) - low
        var seen = 0
        for (along in listOf(-0.4, -0.2, 0.0, 0.2, 0.4)) for (up in listOf(0.1, 0.5, 0.9))
            if (sees(V(o.center.x + o.ux * o.hole.width * along - o.uy * side, o.center.y + o.uy * o.hole.width * along + o.ux * side, low + tall * up), faces)) seen += 1
        return seen >= 2
    }

    /** A point is seen if it's in the picture with nothing in front of it. */
    private fun sees(p: V, faces: List<RoomGuide.Face>): Boolean {
        val d = p - eye
        val deep = d.dot(ahead)
        if (deep < 0.05 || abs(d.dot(V(-ahead.y, ahead.x, 0.0))) > deep * wide || abs(d.z) > deep * wide * DOWN / ACROSS) return false
        val far = kotlin.math.sqrt(d.dot(d))
        val way = d.unit()
        return faces.none { f -> meets(way, f)?.let { it <= far - 0.3 } == true }
    }

    /** How far off a face is that way, if it's there. */
    private fun meets(way: V, f: RoomGuide.Face): Double? {
        val turn = way.dot(f.facing)
        if (abs(turn) < 1e-9) return null
        val far = (f.shape[0] - eye).dot(f.facing) / turn
        if (far < 0) return null
        val p = eye + way * far
        var left = false
        var right = false
        for (i in f.shape.indices) {
            val a = f.shape[i]
            val e = f.shape[(i + 1) % f.shape.size] - a
            val q = p - a
            val s = V(e.y * q.z - e.z * q.y, e.z * q.x - e.x * q.z, e.x * q.y - e.y * q.x).dot(f.facing)
            if (s > 0) left = true else if (s < 0) right = true
            if (left && right) return null
        }
        return far
    }

    private companion object {
        const val ACROSS = 90
        const val DOWN = 60
        /** Fewer dots than that is a sliver nobody would notice. */
        const val ENOUGH = 3
    }
}
