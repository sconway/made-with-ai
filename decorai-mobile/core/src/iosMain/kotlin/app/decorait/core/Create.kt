package app.decorait.core

import app.decorait.core.auth.SecureStore
import app.decorait.core.sell.StoreFront
import app.decorait.core.image.AppleImages
import io.ktor.client.engine.darwin.Darwin
import kotlinx.coroutines.MainScope
import okio.FileSystem
import okio.IOException
import okio.Path.Companion.toPath
import platform.Foundation.NSBundle

fun createDecorait(baseUrl: String, dataDir: String, cacheDir: String, secureStore: SecureStore, previews: Boolean, store: StoreFront?) =
    Decorait(Darwin.create(), FileSystem.SYSTEM, trimmedUrl(baseUrl), folder(dataDir), secureStore, AppleImages, AppleText, folder(cacheDir), MainScope(), previews, store = store,
        stylePhotos = { id -> NSBundle.mainBundle.pathForResource(id, "jpg")?.let { try { FileSystem.SYSTEM.read(it.toPath()) { readByteArray() } } catch (_: IOException) { null } } })
