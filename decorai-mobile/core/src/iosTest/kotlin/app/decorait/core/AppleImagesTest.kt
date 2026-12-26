package app.decorait.core

import app.decorait.core.design.PixelSize
import app.decorait.core.design.NamedColor
import app.decorait.core.design.Shop
import app.decorait.core.design.ShopConfig
import app.decorait.core.image.AppleImages
import app.decorait.core.image.DesignSheet
import app.decorait.core.image.SheetContent
import app.decorait.core.image.Pixels
import app.decorait.core.image.ShapePlan
import app.decorait.core.image.ShareCard
import app.decorait.core.image.toUIImage
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.readBytes
import kotlinx.cinterop.useContents
import platform.UIKit.UIImagePNGRepresentation
import kotlin.io.encoding.Base64
import kotlin.test.*

@OptIn(ExperimentalForeignApi::class)
class AppleImagesTest {
    /** 40 by 20, red then blue, taken with the phone on its side: upright it's 20 by 40, red on top. */
    private val sideways = Base64.decode("/9j/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/4AAQSkZJRgABAQAASABIAAD/wAARCAAUACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8PDw8P/9sAQwECAgIEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/90ABAAD/9oADAMBAAIRAxEAPwD4vooor+Uz/fw8h+Kv/ML/AO2//sleQ1698Vf+YX/23/8AZK8hr/f76Ev/ACbHKf8AuN/6kVT/ABD+l9/ycTM/+4P/AKYpBRRRX9VH81n/0Pi+iiiv5TP9/DyH4q/8wv8A7b/+yV5DXr3xV/5hf/bf/wBkryGv9/voS/8AJscp/wC43/qRVP8AEP6X3/JxMz/7g/8ApikFFFFf1UfzWf/Z")
    private val seeThrough = Base64.decode("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADUlEQVR4nGNgGAUgAAABCAABgukLHQAAAABJRU5ErkJggg==")

    private fun Pixels.at(x: Int, y: Int) = (0..2).map { rgba[(y * width + x) * 4 + it].toInt() and 255 }
    private fun List<Int>.isRed() = this[0] > 180 && this[2] < 80
    private fun List<Int>.isBlue() = this[2] > 180 && this[0] < 80

    @Test fun aPhotoIsTurnedUprightAndForgetsItsExtras() {
        assertEquals(PixelSize(20, 40), AppleImages.size(sideways))
        val photo = AppleImages.toRoomPhoto(sideways, 2048)!!
        assertEquals(PixelSize(20, 40), AppleImages.size(photo))
        val seen = AppleImages.pixels(photo, 20)!!
        assertTrue(seen.at(10, 5).isRed() && seen.at(10, 35).isBlue(), "${seen.at(10, 5)} ${seen.at(10, 35)}")
        assertEquals(PixelSize(10, 20), AppleImages.size(AppleImages.toRoomPhoto(sideways, 20)!!))
    }

    @Test fun seeThroughBecomesWhite() =
        assertTrue(AppleImages.pixels(AppleImages.toRoomPhoto(seeThrough, 2048)!!, 8)!!.at(4, 4).all { it > 250 })

    @Test fun aPartIsTakenFromTheRightPlace() {
        val bottom = AppleImages.reshape(sideways, ShapePlan(0, 24, 20, 16, 100, 80))!!
        assertEquals(PixelSize(100, 80), AppleImages.size(bottom))
        assertTrue(AppleImages.pixels(bottom, 10)!!.at(5, 4).isBlue())
    }

    @Test fun whatIsNoPictureIsNull() {
        assertNull(AppleImages.toRoomPhoto("hello".encodeToByteArray(), 2048))
        assertNull(AppleImages.size(ByteArray(0)))
    }

    @Test fun theShareCardShowsBothPictures() {
        val size = PixelSize(20, 40)
        val card = AppleImages.card(listOf(sideways, sideways), ShareCard.card(size, size, "decorait.app"))!!
        assertEquals(PixelSize(1440, 1494), AppleImages.size(card))
        val seen = AppleImages.pixels(card, 1440)!!
        for (x in listOf(300, 1100)) assertTrue(seen.at(x, 200).isRed() && seen.at(x, 1000).isBlue(), "$x: ${seen.at(x, 200)} ${seen.at(x, 1000)}")
        assertTrue(seen.at(5, 5).all { it > 240 })
        // The wordmark is there, dark on paper.
        assertTrue((40..200).any { seen.at(it, 1442).sum() < 300 })
    }

    @Test fun theDesignSheetIsDrawn() {
        val content = SheetContent("Japandi", "Sage", listOf(NamedColor("Sage", "#ff0000")), Shop.fromPicks("Japandi", listOf("sofa", "rug"), ShopConfig()).rows)
        val size = PixelSize(20, 40)
        val (plan, links) = DesignSheet.plan(content, size, size, size, "December 4, 2026", "https://decorait.app") { t, s, w -> AppleImages.widthOf(t, s, w, w == DesignSheet.SERIF) }
        val page = AppleImages.card(listOf(sideways, sideways, sideways), plan)!!
        assertEquals(PixelSize(2200, 1700), AppleImages.size(page))
        val seen = AppleImages.pixels(page, 2200)!!
        assertTrue(seen.at(746, 1170).isRed(), "the color's dot: ${seen.at(746, 1170)}")
        assertTrue(seen.at(1000, 197).let { it.sum() in 600..700 }, "the line under the heading: ${seen.at(1000, 197)}")
        // Each store's name is where its link is, and inside the page.
        assertEquals(7, links.size)
        for (l in links) {
            assertTrue(l.x > 0 && l.x + l.width < 2200 && l.y + l.height < 1700)
            val y = (l.y + l.height / 2).toInt()
            assertTrue((l.x.toInt() until (l.x + l.width).toInt()).any { x -> (y - 12..y + 12).any { seen.at(x, it).sum() < 500 } }, l.url)
        }
        // Words are drawn as wide as they were measured: none stick out on the right.
        val edge = links.dropLast(1).maxOf { it.x + it.width }.toInt() - 6
        for (y in 1010..1400) for (x in edge + 1..edge + 12) assertTrue(seen.at(x, y).all { it > 225 }, "$x,$y ${seen.at(x, y)}")
        assertTrue(AppleImages.widthOf("Amazon", 26.0, 600, false) > AppleImages.widthOf("Amazon", 26.0, 400, false))
    }

    @Test fun aPictureIsReadAtTheSizeAskedFor() {
        val seen = AppleImages.pixels(sideways, PixelSize(8, 8))!!
        assertEquals(PixelSize(8, 8), PixelSize(seen.width, seen.height))
        assertTrue(seen.at(4, 1).isRed() && seen.at(4, 6).isBlue())
    }

    @Test fun drawnPixelsAreWrittenAsTheyAre() {
        val drawn = Pixels(3, 2, ByteArray(24) { if (it % 4 == 3) -1 else (it * 9).toByte() })
        // Masks and outlines go out as PNG: not one value may change.
        assertContentEquals(drawn.rgba, AppleImages.pixels(AppleImages.png(drawn)!!, PixelSize(3, 2))!!.rgba)
        val flat = Pixels(16, 16, ByteArray(16 * 16 * 4) { listOf(200, 60, 40, 255)[it % 4].toByte() })
        assertTrue(AppleImages.pixels(AppleImages.jpeg(flat, 92)!!, PixelSize(16, 16))!!.at(8, 8).isRed())
    }

    @Test fun theTintForTheScreenKeepsItsSizeAndIsSeeThrough() {
        val tint = Pixels(4, 2, ByteArray(32) { if (it < 16) 0 else listOf(45, 46, 109, 115)[it % 4].toByte() })
        val image = tint.toUIImage()!!
        assertEquals(4.0 to 2.0, image.size.useContents { width to height })
        // On white, the top half is still white; the lower one is tinted.
        val seen = AppleImages.pixels(UIImagePNGRepresentation(image)!!.let { data -> data.bytes!!.readBytes(data.length.toInt()) }, PixelSize(4, 2))!!
        assertTrue(seen.at(1, 0).all { it > 250 } && seen.at(1, 1).let { it[2] > 230 && it[0] in 170..200 }, "${seen.at(1, 0)} ${seen.at(1, 1)}")
    }
}
