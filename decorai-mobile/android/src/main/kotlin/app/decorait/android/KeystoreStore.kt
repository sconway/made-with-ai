package app.decorait.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import app.decorait.core.auth.SecureStore
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Values encrypted with a key that never leaves the phone's Keystore. */
class KeystoreStore(context: Context) : SecureStore {
    private val prefs = context.getSharedPreferences("secure", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val keystore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keystore.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            generateKey()
        }
    }

    override fun read(key: String): String? {
        val sealed = Base64.decode(prefs.getString(key, null) ?: return null, Base64.NO_WRAP)
        return try {
            Cipher.getInstance(CIPHER).run {
                init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, IV_BYTES))
                updateAAD(key.toByteArray())
                String(doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES))
            }
        } catch (_: GeneralSecurityException) {
            // The key is gone (some phones drop it when the lock screen changes): sign in again.
            prefs.edit { remove(key) }
            null
        }
    }

    override fun write(key: String, value: String?) {
        if (value == null) return prefs.edit(commit = true) { remove(key) }
        val sealed = Cipher.getInstance(CIPHER).run {
            init(Cipher.ENCRYPT_MODE, key())
            updateAAD(key.toByteArray())
            iv + doFinal(value.toByteArray())
        }
        // At once: a refresh token that's used and not kept is a lost sign-in.
        prefs.edit(commit = true) { putString(key, Base64.encodeToString(sealed, Base64.NO_WRAP)) }
    }

    private companion object {
        const val ALIAS = "decorait"
        const val CIPHER = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
    }
}
