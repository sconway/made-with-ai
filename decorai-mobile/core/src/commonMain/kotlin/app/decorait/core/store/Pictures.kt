package app.decorait.core.store

import app.decorait.core.net.Http
import okio.ByteString.Companion.encodeUtf8
import okio.FileSystem
import okio.IOException
import okio.Path

/**
 * The library's pictures, downloaded once. The addresses are signed and new
 * each time; the part before the "?" says which picture it is.
 */
internal class Pictures(private val fs: FileSystem, private val dir: Path, private val http: Http) {
    /** @return its file */
    suspend fun file(url: String): Path {
        val path = dir / url.substringBefore('?').encodeUtf8().sha256().hex()
        if (fs.exists(path)) return path
        val bytes = http.bytes(url)
        if (writeWhole(fs, path) { bytes }) trim()
        return path
    }

    /** Null when the phone is out of space. */
    suspend fun bytes(url: String): ByteArray? = try { fs.read(file(url)) { readByteArray() } } catch (_: IOException) { null }

    private fun trim() = try {
        fs.list(dir).sortedByDescending { fs.metadataOrNull(it)?.lastModifiedAtMillis ?: 0 }.drop(KEEP).forEach { fs.delete(it) }
    } catch (_: IOException) { }

    fun clear() = try { fs.deleteRecursively(dir) } catch (_: IOException) { }

    private companion object { const val KEEP = 120 }
}
