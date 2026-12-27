package app.decorait.android

import android.app.Activity
import android.app.Application
import app.decorait.core.Decorait
import app.decorait.core.createDecorait
import app.decorait.core.sell.StoreFront
import java.lang.ref.WeakReference

class DecoraitApplication : Application() {
    lateinit var core: Decorait
        private set

    private lateinit var store: StoreFront

    fun showsStoreOver(screen: Activity) { (store as? OverScreen)?.screen = WeakReference(screen) }

    override fun onCreate() {
        super.onCreate()
        store = storeFor(this)
        core = createDecorait(BuildConfig.API_BASE_URL, noBackupFilesDir.path + "/decorait", cacheDir.path + "/decorait", KeystoreStore(this), assets, previews = BuildConfig.DEBUG, store = store)
    }
}
