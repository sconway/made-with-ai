package app.decorait.android

import android.app.Application
import app.decorait.core.Decorait
import app.decorait.core.createDecorait

class DecoraitApplication : Application() {
    lateinit var core: Decorait
        private set

    override fun onCreate() {
        super.onCreate()
        core = createDecorait(BuildConfig.API_BASE_URL, noBackupFilesDir.path + "/decorait", cacheDir.path + "/decorait", KeystoreStore(this), assets, previews = BuildConfig.DEBUG)
    }
}
