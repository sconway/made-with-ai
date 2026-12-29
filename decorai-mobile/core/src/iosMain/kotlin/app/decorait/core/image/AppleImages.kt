@file:OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)

package app.decorait.core.image

import app.decorait.core.PlanModel
import app.decorait.core.RedesignModel
import app.decorait.core.WoodView
import app.decorait.core.wood.BoardMesh
import app.decorait.core.design.PixelSize
import app.decorait.core.plan.PlanDrawing
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.DoubleVar
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.alloc
import kotlinx.cinterop.convert
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.cinterop.readBytes
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.useContents
import kotlinx.cinterop.usePinned
import kotlinx.cinterop.value
import platform.CoreFoundation.CFDataCreate
import platform.CoreFoundation.CFDataCreateMutable
import platform.CoreFoundation.CFDataGetBytePtr
import platform.CoreFoundation.CFDataGetLength
import platform.CoreFoundation.CFDictionaryCreateMutable
import platform.CoreFoundation.CFDictionaryRef
import platform.CoreFoundation.CFDictionarySetValue
import platform.CoreFoundation.CFNumberCreate
import platform.CoreFoundation.CFRelease
import platform.CoreFoundation.CFStringRef
import platform.CoreFoundation.kCFBooleanTrue
import platform.CoreFoundation.kCFNumberDoubleType
import platform.CoreFoundation.kCFTypeDictionaryKeyCallBacks
import platform.CoreFoundation.kCFTypeDictionaryValueCallBacks
import platform.CoreGraphics.CGBitmapContextCreate
import platform.CoreGraphics.CGBitmapContextCreateImage
import platform.CoreGraphics.CGBitmapContextGetData
import platform.CoreGraphics.CGColorSpaceCreateWithName
import platform.CoreGraphics.CGColorSpaceRelease
import platform.CoreGraphics.CGContextDrawImage
import platform.CoreGraphics.CGContextFillRect
import platform.CoreGraphics.CGContextRef
import platform.CoreGraphics.CGContextRelease
import platform.CoreGraphics.CGContextRestoreGState
import platform.CoreGraphics.CGContextSaveGState
import platform.CoreGraphics.CGContextScaleCTM
import platform.CoreGraphics.CGContextTranslateCTM
import platform.CoreGraphics.CGContextSetInterpolationQuality
import platform.CoreGraphics.CGContextSetRGBFillColor
import platform.CoreGraphics.CGImageAlphaInfo
import platform.CoreGraphics.CGImageCreateWithImageInRect
import platform.CoreGraphics.CGImageGetHeight
import platform.CoreGraphics.CGImageGetWidth
import platform.CoreGraphics.CGImageRef
import platform.CoreGraphics.CGImageRelease
import platform.CoreGraphics.CGPointMake
import platform.CoreGraphics.CGRectMake
import platform.CoreGraphics.CGSizeMake
import platform.CoreGraphics.kCGColorSpaceSRGB
import platform.CoreGraphics.kCGInterpolationHigh
import platform.Foundation.CFBridgingRetain
import platform.Foundation.NSData
import platform.Foundation.NSString
import platform.Foundation.create
import platform.ImageIO.CGImageDestinationAddImage
import platform.ImageIO.CGImageDestinationCreateWithData
import platform.ImageIO.CGImageDestinationFinalize
import platform.ImageIO.CGImageSourceCreateThumbnailAtIndex
import platform.ImageIO.CGImageSourceCreateWithData
import platform.ImageIO.kCGImageDestinationLossyCompressionQuality
import platform.ImageIO.kCGImageSourceCreateThumbnailFromImageAlways
import platform.ImageIO.kCGImageSourceCreateThumbnailWithTransform
import platform.ImageIO.kCGImageSourceThumbnailMaxPixelSize
import platform.UIKit.NSFontAttributeName
import platform.UIKit.NSForegroundColorAttributeName
import platform.UIKit.NSKernAttributeName
import platform.UIKit.UIBezierPath
import platform.UIKit.UIColor
import platform.UIKit.UIFont
import platform.UIKit.UIFontDescriptorSystemDesignSerif
import platform.UIKit.UIFontWeightMedium
import platform.UIKit.UIFontWeightRegular
import platform.UIKit.UIFontWeightSemibold
import platform.UIKit.UIGraphicsGetCurrentContext
import platform.UIKit.UIGraphicsImageRenderer
import platform.UIKit.UIGraphicsImageRendererFormat
import platform.UIKit.UIImage
import platform.UIKit.UIRectFill
import platform.UIKit.drawAtPoint
import platform.UIKit.sizeWithAttributes
import platform.posix.memcpy
import kotlin.math.max
import kotlin.math.roundToInt

/** Longer than any phone's photo, so asking for it means "full size". */
private const val FULL = 20_000

internal object AppleImages : ImageTools {
    override fun toRoomPhoto(bytes: ByteArray, maxEdge: Int) = decoded(bytes, maxEdge) { jpeg(it, it.width, it.height, 0.88) }

    override fun size(bytes: ByteArray) = decoded(bytes, FULL) { PixelSize(it.width, it.height) }

    override fun pixels(bytes: ByteArray, width: Int): Pixels? = decoded(bytes, FULL) { photo ->
        read(photo, PixelSize(width, max(1, (photo.height.toDouble() * width / photo.width).roundToInt())))
    }
    override fun pixels(bytes: ByteArray, size: PixelSize): Pixels? = decoded(bytes, FULL) { read(it, size) }

    private fun read(photo: CGImageRef, size: PixelSize) = drawn(photo, size.width, size.height) { page ->
        CGBitmapContextGetData(page)?.let { Pixels(size.width, size.height, it.readBytes(size.width * size.height * 4)) }
    }

    override fun jpeg(pixels: Pixels, quality: Int) = write(pixels, "public.jpeg", quality / 100.0)
    override fun png(pixels: Pixels) = write(pixels, "public.png", 1.0)

    private fun write(pixels: Pixels, type: String, quality: Double) = image(pixels, seeThrough = false)?.let { picture -> encoded(picture, type, quality).also { CGImageRelease(picture) } }

    /** @param seeThrough its colors are already multiplied by how see-through they are */
    fun image(pixels: Pixels, seeThrough: Boolean): CGImageRef? {
        val srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB)
        val how = if (seeThrough) CGImageAlphaInfo.kCGImageAlphaPremultipliedLast else CGImageAlphaInfo.kCGImageAlphaNoneSkipLast
        return pixels.rgba.usePinned { pinned ->
            // The picture made from it is a copy.
            val page = CGBitmapContextCreate(pinned.addressOf(0), pixels.width.convert(), pixels.height.convert(), 8.convert(), (pixels.width * 4).convert(), srgb, how.value)
            CGColorSpaceRelease(srgb)
            page?.let { CGBitmapContextCreateImage(it).also { _ -> CGContextRelease(page) } }
        }
    }

    override fun reshape(bytes: ByteArray, plan: ShapePlan) = decoded(bytes, FULL) { photo ->
        val part = CGImageCreateWithImageInRect(photo, CGRectMake(plan.x.toDouble(), plan.y.toDouble(), plan.cropWidth.toDouble(), plan.cropHeight.toDouble()))
        part?.let { jpeg(it, plan.width, plan.height, 0.92).also { _ -> CGImageRelease(part) } }
    }

    override fun card(pictures: List<ByteArray>, plan: CardPlan): ByteArray? {
        // Decoded no larger than the card needs, and upright.
        val images = pictures.map { bytes -> decoded(bytes, 2048) { UIImage.imageWithCGImage(it) } ?: return null }
        val format = UIGraphicsImageRendererFormat().apply { scale = 1.0; opaque = true }
        val renderer = UIGraphicsImageRenderer(CGSizeMake(plan.width.toDouble(), plan.height.toDouble()), format)
        return renderer.JPEGDataWithCompressionQuality(plan.quality / 100.0) {
            ink(CardPlan.PAPER).setFill()
            UIRectFill(CGRectMake(0.0, 0.0, plan.width.toDouble(), plan.height.toDouble()))
            for (p in plan.panels) {
                CGContextSaveGState(UIGraphicsGetCurrentContext())
                UIBezierPath.bezierPathWithRoundedRect(CGRectMake(p.x, p.y, p.width, p.height), CardPlan.RADIUS).addClip()
                // The whole picture, placed so that its part to show fills the frame.
                val across = p.width / p.across
                val down = p.height / p.down
                images[p.picture].drawInRect(CGRectMake(p.x - p.left * across, p.y - p.top * down, across, down))
                CGContextRestoreGState(UIGraphicsGetCurrentContext())
                p.label?.let { label ->
                    val font = UIFont.systemFontOfSize(CardPlan.LABEL_SIZE, UIFontWeightSemibold)
                    val x = p.x + CardPlan.LABEL_INSET
                    val y = p.y + p.height - CardPlan.LABEL_INSET - CardPlan.LABEL_HEIGHT
                    ink(CardPlan.PILL).setFill()
                    UIBezierPath.bezierPathWithRoundedRect(CGRectMake(x, y, widthOf(label, font) + CardPlan.LABEL_PAD * 2, CardPlan.LABEL_HEIGHT), CardPlan.LABEL_HEIGHT / 2).fill()
                    write(label, x + CardPlan.LABEL_PAD, y + CardPlan.LABEL_HEIGHT / 2, font, UIColor.whiteColor)
                }
            }
            for (r in plan.rects) {
                ink(r.color).setFill()
                UIRectFill(CGRectMake(r.x, r.y, r.width, r.height))
            }
            for (d in plan.dots) {
                val circle = UIBezierPath.bezierPathWithOvalInRect(CGRectMake(d.x - d.radius, d.y - d.radius, d.radius * 2, d.radius * 2))
                ink(d.color).setFill()
                circle.fill()
                ink(d.rim).setStroke()
                circle.lineWidth = 2.0
                circle.stroke()
            }
            var end = 0.0
            for (t in plan.texts) {
                val font = font(t.size, t.weight, t.serif)
                val width = widthOf(t.text, font)
                val x = if (t.after) end + t.x else if (t.fromRight) t.x - width else t.x
                write(t.text, x, if (t.onLine) t.middle - font.ascender + font.lineHeight / 2 else t.middle, font, ink(t.color), t.spacing)
                end = x + width
            }
        }.let { data -> data.bytes?.readBytes(data.length.toInt()) }
    }

    override fun plan(drawing: PlanDrawing, width: Int, height: Int, pictures: Map<String, ByteArray>, quality: Int?): ByteArray? {
        val images = pictures.mapNotNull { (id, bytes) -> decoded(bytes, 2048) { UIImage.imageWithCGImage(it) }?.let { id to it } }.toMap()
        val format = UIGraphicsImageRendererFormat().apply { scale = 1.0; opaque = true }
        val renderer = UIGraphicsImageRenderer(CGSizeMake(width.toDouble(), height.toDouble()), format)
        val draw = {
            val page = UIGraphicsGetCurrentContext()
            UIColor.whiteColor.setFill()
            UIRectFill(CGRectMake(0.0, 0.0, width.toDouble(), height.toDouble()))
            CGContextScaleCTM(page, width / drawing.width, height / drawing.height)
            CGContextTranslateCTM(page, -drawing.x, -drawing.y)
            PlanPen.draw(drawing.shapes, 1.0) { images[it.id] }
        }
        val data = if (quality == null) renderer.PNGDataWithActions { draw() } else renderer.JPEGDataWithCompressionQuality(quality / 100.0) { draw() }
        return data.bytes?.readBytes(data.length.toInt())
    }

    override fun widthOf(text: String, size: Double, weight: Int, serif: Boolean) = widthOf(text, font(size, weight, serif))

    private fun font(size: Double, weight: Int, serif: Boolean): UIFont {
        val plain = UIFont.systemFontOfSize(size, if (weight >= 600) UIFontWeightSemibold else if (weight >= 500) UIFontWeightMedium else UIFontWeightRegular)
        return if (serif) plain.fontDescriptor.fontDescriptorWithDesign(UIFontDescriptorSystemDesignSerif)?.let { UIFont.fontWithDescriptor(it, size) } ?: plain else plain
    }

    fun ink(argb: Long): UIColor {
        fun part(shift: Int) = ((argb shr shift) and 0xFF) / 255.0
        return UIColor(red = part(16), green = part(8), blue = part(0), alpha = part(24))
    }

    @Suppress("CAST_NEVER_SUCCEEDS")
    private fun widthOf(text: String, font: UIFont) = (text as NSString).sizeWithAttributes(mapOf<Any?, Any?>(NSFontAttributeName to font)).useContents { width }

    @Suppress("CAST_NEVER_SUCCEEDS")
    private fun write(text: String, x: Double, middle: Double, font: UIFont, color: UIColor, spacing: Double = 0.0) =
        (text as NSString).drawAtPoint(CGPointMake(x, middle - font.lineHeight / 2), buildMap<Any?, Any?> {
            put(NSFontAttributeName, font)
            put(NSForegroundColorAttributeName, color)
            // Zero isn't "as usual": it turns off the font's own spacing.
            if (spacing != 0.0) put(NSKernAttributeName, spacing)
        })

    private val CGImageRef.width get() = CGImageGetWidth(this).toInt()
    private val CGImageRef.height get() = CGImageGetHeight(this).toInt()

    /** Turned the right way up, and never larger than it was. */
    private fun <T> decoded(bytes: ByteArray, maxEdge: Int, use: (CGImageRef) -> T?): T? {
        if (bytes.isEmpty()) return null
        val data = bytes.usePinned { CFDataCreate(null, it.addressOf(0).reinterpret(), bytes.size.convert()) } ?: return null
        val source = CGImageSourceCreateWithData(data, null)
        val options = dictionary(
            kCGImageSourceCreateThumbnailFromImageAlways to null,
            kCGImageSourceCreateThumbnailWithTransform to null,
            kCGImageSourceThumbnailMaxPixelSize to maxEdge.toDouble(),
        )
        try {
            val image = source?.let { CGImageSourceCreateThumbnailAtIndex(it, 0.convert(), options) } ?: return null
            return try { use(image) } finally { CGImageRelease(image) }
        } finally {
            CFRelease(options)
            source?.let { CFRelease(it) }
            CFRelease(data)
        }
    }

    private fun <T> drawn(image: CGImageRef, width: Int, height: Int, use: (CGContextRef) -> T?): T? {
        val srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB)
        val page = CGBitmapContextCreate(null, width.convert(), height.convert(), 8.convert(), (width * 4).convert(), srgb, CGImageAlphaInfo.kCGImageAlphaNoneSkipLast.value)
        CGColorSpaceRelease(srgb)
        page ?: return null
        val all = CGRectMake(0.0, 0.0, width.toDouble(), height.toDouble())
        CGContextSetRGBFillColor(page, 1.0, 1.0, 1.0, 1.0) // a JPEG has no see-through
        CGContextFillRect(page, all)
        CGContextSetInterpolationQuality(page, kCGInterpolationHigh)
        CGContextDrawImage(page, all, image)
        return try { use(page) } finally { CGContextRelease(page) }
    }

    private fun jpeg(image: CGImageRef, width: Int, height: Int, quality: Double): ByteArray? = drawn(image, width, height) { page ->
        CGBitmapContextCreateImage(page)?.let { picture -> encoded(picture, "public.jpeg", quality).also { CGImageRelease(picture) } }
    }

    private fun encoded(picture: CGImageRef, format: String, quality: Double): ByteArray? {
        val out = CFDataCreateMutable(null, 0)
        @Suppress("UNCHECKED_CAST")
        val type = CFBridgingRetain(NSString.create(string = format)) as CFStringRef
        val destination = CGImageDestinationCreateWithData(out, type, 1.convert(), null)
        val options = dictionary(kCGImageDestinationLossyCompressionQuality to quality)
        CGImageDestinationAddImage(destination, picture, options)
        val written = CGImageDestinationFinalize(destination)
        val bytes = if (written) CFDataGetBytePtr(out)?.readBytes(CFDataGetLength(out).toInt()) else null
        destination?.let { CFRelease(it) }
        CFRelease(options)
        CFRelease(type)
        CFRelease(out)
        return bytes
    }

    /** null stands for true. */
    private fun dictionary(vararg entries: Pair<CFStringRef?, Double?>): CFDictionaryRef {
        val made = CFDictionaryCreateMutable(null, 0, kCFTypeDictionaryKeyCallBacks.ptr, kCFTypeDictionaryValueCallBacks.ptr)!!
        for ((key, value) in entries) {
            if (value == null) {
                CFDictionarySetValue(made, key, kCFBooleanTrue)
            } else memScoped {
                val number = CFNumberCreate(null, kCFNumberDoubleType, alloc<DoubleVar>().apply { this.value = value }.ptr)
                CFDictionarySetValue(made, key, number)
                CFRelease(number)
            }
        }
        return made
    }
}

/** For Swift: the photo as the picker or camera gives it. */
fun RedesignModel.choosePhoto(data: NSData) = choosePhoto(data.toBytes())
fun RedesignModel.chooseStylePhoto(data: NSData) = chooseStylePhoto(data.toBytes())
fun PlanModel.addPicture(data: NSData) = addPicture(data.toBytes())
fun PlanModel.openFile(name: String, data: NSData) = openFile(name, data.toBytes())

/** For the graphics chip: all the numbers at once. */
fun WoodView.corners(): NSData = mesh.corners.toData()
fun BoardMesh.Sun.cornerData(): NSData = corners.toData()
fun BoardMesh.Sun.matrixData(): NSData = matrix.toData()
fun WoodView.cameraData(): NSData = camera.toData()
/** Its dots: red, green, blue and one more, row by row. */
fun Pixels.dots(): NSData = rgba.usePinned { NSData.create(bytes = it.addressOf(0), length = rgba.size.toULong()) }
private fun FloatArray.toData(): NSData = if (isEmpty()) NSData() else usePinned { NSData.create(bytes = it.addressOf(0), length = (size * 4).toULong()) }

private fun NSData.toBytes() = ByteArray(length.toInt()).also { all -> if (all.isNotEmpty()) all.usePinned { memcpy(it.addressOf(0), bytes, length) } }

/** For the screen. */
fun Pixels.toUIImage(): UIImage? = AppleImages.image(this, seeThrough = true)?.let { picture -> UIImage.imageWithCGImage(picture).also { CGImageRelease(picture) } }
