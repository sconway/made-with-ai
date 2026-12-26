package app.decorait.core

import android.content.res.AssetManager
import app.decorait.core.auth.SecureStore
import app.decorait.core.image.AndroidImages
import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.MainScope
import okio.FileSystem
import java.io.IOException

fun createDecorait(baseUrl: String, dataDir: String, cacheDir: String, secureStore: SecureStore, assets: AssetManager, previews: Boolean) =
    Decorait(OkHttp.create(), FileSystem.SYSTEM, trimmedUrl(baseUrl), folder(dataDir), secureStore, AndroidImages, AndroidText, folder(cacheDir), MainScope(), previews,
        stylePhotos = { id -> try { assets.open("styles/$id.jpg").use { it.readBytes() } } catch (_: IOException) { null } })
