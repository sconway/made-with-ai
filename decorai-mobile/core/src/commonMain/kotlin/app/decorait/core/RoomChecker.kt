package app.decorait.core

import app.decorait.core.area.Outliner
import app.decorait.core.design.RoomAnswer
import app.decorait.core.design.RoomCheck
import app.decorait.core.image.ImageTools
import app.decorait.core.net.Api
import app.decorait.core.net.ApiException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Compares a new version with the picture it began from, while it's already on
 * screen. If that fails nothing is said about the room.
 */
internal class RoomChecker(private val scope: CoroutineScope, private val worker: CoroutineDispatcher, private val api: Api, private val redesign: RedesignModel, private val outliner: Outliner, private val images: ImageTools) {
    init { redesign.onMade = ::check }

    /** @param asked what the version was made from, in words: changes it asked for are fine */
    private fun check(id: String, baseId: String, asked: String?) {
        scope.launch {
            try {
                // Shop reads the same small pictures, so they're usually sent once.
                val before = small(baseId) ?: return@launch
                val after = small(id) ?: return@launch
                val answer = api.withPicture(null, { before }) { from -> api.withPicture(null, { after }) { to -> api.compareRooms(from, to, asked) } }
                redesign.keepAnswer(id, RoomAnswer(RoomCheck.changes(answer)))
            } catch (_: ApiException) { }
        }
    }

    private suspend fun small(id: String): ByteArray? {
        val bytes = redesign.bytes(id) ?: return null
        return outliner.small(bytes, withContext(worker) { images.size(bytes) } ?: return null)
    }
}
