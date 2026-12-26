package app.decorait.core

import android.icu.text.DateFormat
import java.text.Normalizer
import java.util.Date
import java.util.Locale

internal object AndroidText : PhoneText {
    private val accents = Regex("\\p{Mn}+")

    override fun date(ms: Long, parts: String, english: Boolean): String =
        DateFormat.getInstanceForSkeleton(parts, if (english) Locale.US else Locale.getDefault()).format(Date(ms))

    override fun fold(text: String) = Normalizer.normalize(text, Normalizer.Form.NFD).replace(accents, "").lowercase()
}
