package app.decorait.core

import platform.Foundation.NSCaseInsensitiveSearch
import platform.Foundation.NSDate
import platform.Foundation.NSDateFormatter
import platform.Foundation.NSDiacriticInsensitiveSearch
import platform.Foundation.NSLocale
import platform.Foundation.NSString
import platform.Foundation.dateWithTimeIntervalSince1970
import platform.Foundation.stringByFoldingWithOptions

internal object AppleText : PhoneText {
    override fun date(ms: Long, parts: String, english: Boolean): String = NSDateFormatter().run {
        if (english) locale = NSLocale("en_US")
        setLocalizedDateFormatFromTemplate(parts)
        stringFromDate(NSDate.dateWithTimeIntervalSince1970(ms / 1000.0))
    }

    @Suppress("CAST_NEVER_SUCCEEDS")
    override fun fold(text: String): String =
        (text as NSString).stringByFoldingWithOptions(NSDiacriticInsensitiveSearch or NSCaseInsensitiveSearch, null)
}
