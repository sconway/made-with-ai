package app.decorait.core.image

import app.decorait.core.design.PixelSize
import kotlin.math.floor
import kotlin.math.max

/**
 * A picture in a rounded frame, filling it. [left], [top], [across] and [down]
 * are the part of it to show, as fractions of the whole.
 */
data class CardPanel(
    val picture: Int, val x: Double, val y: Double, val width: Double, val height: Double,
    val left: Double, val top: Double, val across: Double, val down: Double,
    /** Set on a dark pill in the bottom corner. */
    val label: String?,
)

/**
 * One line, centered on [middle], or standing on it if [onLine]. [after]:
 * starts [x] past the end of the line before; [fromRight]: ends at [x].
 * [spacing]: extra, between letters.
 */
data class CardText(val text: String, val x: Double, val middle: Double, val size: Double, val serif: Boolean, val color: Long, val after: Boolean = false, val fromRight: Boolean = false, val weight: Int = 400, val spacing: Double = 0.0, val onLine: Boolean = false)

data class CardRect(val x: Double, val y: Double, val width: Double, val height: Double, val color: Long)

/** [rim]: a thin line around it, for a color close to the paper's. */
data class CardDot(val x: Double, val y: Double, val radius: Double, val color: Long, val rim: Long)

data class CardPlan(val width: Int, val height: Int, val panels: List<CardPanel>, val texts: List<CardText>, val quality: Int, val rects: List<CardRect> = emptyList(), val dots: List<CardDot> = emptyList()) {
    companion object {
        const val PAPER = 0xFFFDFCFA
        const val PILL = 0xB814110D
        const val RADIUS = 22.0
        const val LABEL_SIZE = 22.0
        const val LABEL_INSET = 18.0
        const val LABEL_PAD = 16.0
        const val LABEL_HEIGHT = 42.0
    }
}

/** The picture a design is shared as: the web app's src/shareImage.js, measure for measure. */
object ShareCard {
    private const val INK = 0xFF201E1A
    private const val MUTED = 0xFF6B6355
    private const val PAD = 36.0
    private const val GAP = 14.0
    private const val FOOTER = 104.0

    /** Before and after, one above the other, or side by side in a tall room. [before] null: the design alone. */
    fun card(before: PixelSize?, after: PixelSize, host: String): CardPlan {
        val guide = before ?: after
        val ratio = guide.width.toDouble() / guide.height
        val pictures = listOfNotNull(before, after)
        val beside = before != null && ratio < 1
        val width = if (beside) 1440 else 1080
        val panelWidth = if (beside) (width - PAD * 2 - GAP) / 2 else width - PAD * 2
        val panelHeight = floor(panelWidth / ratio + 0.5)
        val panels = pictures.mapIndexed { i, size ->
            panel(i, size, if (beside) PAD + i * (panelWidth + GAP) else PAD, if (beside) PAD else PAD + i * (panelHeight + GAP), panelWidth, panelHeight, label(before, i))
        }
        val panelsHeight = if (beside) panelHeight else panelHeight * pictures.size + GAP * (pictures.size - 1)
        val middle = PAD + panelsHeight + FOOTER / 2
        val texts = listOf(
            CardText("DecorAIt", PAD, middle, 44.0, true, INK),
            CardText(if (before != null) "My room, reimagined" else "Reimagine your space", 22.0, middle + 3, 24.0, false, MUTED, after = true),
            CardText(host, width - PAD, middle + 3, 24.0, false, MUTED, fromRight = true),
        )
        return CardPlan(width, (PAD + panelsHeight + FOOTER).toInt(), panels, texts, 90)
    }

    /** What a chat shows when a link is pasted into it: the size they all expect. */
    fun linkPreview(before: PixelSize?, after: PixelSize): CardPlan {
        val side = 18.0
        val gap = 10.0
        val height = 630 - 78 - side
        val pictures = listOfNotNull(before, after)
        val width = (1200 - side * 2 - gap * (pictures.size - 1)) / pictures.size
        val middle = 630 - 39 + 2.0
        return CardPlan(
            1200, 630, pictures.mapIndexed { i, size -> panel(i, size, side + i * (width + gap), side, width, height, label(before, i)) },
            listOf(
                CardText("DecorAIt", side + 6, middle, 40.0, true, INK),
                CardText(if (before != null) "One room, before and after" else "Reimagine your space", 20.0, middle + 3, 22.0, false, MUTED, after = true),
            ),
            86,
        )
    }

    private fun label(before: PixelSize?, index: Int) = if (before == null) null else if (index == 0) "BEFORE" else "AFTER"

    internal fun panel(index: Int, size: PixelSize, x: Double, y: Double, width: Double, height: Double, label: String?): CardPanel {
        val scale = max(width / size.width, height / size.height)
        val across = width / scale / size.width
        val down = height / scale / size.height
        return CardPanel(index, x, y, width, height, (1 - across) / 2, (1 - down) / 2, across, down, label)
    }
}
