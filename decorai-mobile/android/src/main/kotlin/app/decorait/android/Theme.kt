package app.decorait.android

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import app.decorait.core.design.Tokens as T

/** The web app's tokens (core's Tokens.kt) as a Material theme. Light only, as the web app is. */
@Composable
fun DecoraitTheme(content: @Composable () -> Unit) = MaterialTheme(
    colorScheme = lightColorScheme(
        primary = Color(T.accentPrimary), onPrimary = Color(T.textOnAccent),
        primaryContainer = Color(T.accentPrimarySubtle), onPrimaryContainer = Color(T.accentPrimaryActive),
        secondary = Color(T.accentSecondary), onSecondary = Color(T.textOnAccent),
        secondaryContainer = Color(T.accentPrimarySubtle), onSecondaryContainer = Color(T.accentPrimary),
        background = Color(T.bgPrimary), onBackground = Color(T.textPrimary),
        surface = Color(T.bgPrimary), onSurface = Color(T.textPrimary),
        surfaceVariant = Color(T.bgTertiary), onSurfaceVariant = Color(T.textSecondary),
        surfaceContainer = Color(T.bgSecondary), surfaceContainerHigh = Color(T.surfaceRaised),
        outline = Color(T.borderStrong), outlineVariant = Color(T.borderSubtle),
        error = Color(T.statusError), onError = Color(T.textOnAccent),
        errorContainer = Color(T.statusErrorBg), onErrorContainer = Color(T.statusError),
    ),
    shapes = Shapes(
        small = RoundedCornerShape(T.radiusSm.dp),
        medium = RoundedCornerShape(T.radiusMd.dp),
        large = RoundedCornerShape(T.radiusLg.dp),
    ),
    // Line heights in sp, as Material's own are: text fields animate between styles, which fails across units.
    typography = Typography(
        displaySmall = TextStyle(fontFamily = FontFamily.Serif, fontSize = T.font3xl.sp, lineHeight = (T.font3xl * 1.15).sp, letterSpacing = (-0.02).em),
        headlineSmall = TextStyle(fontFamily = FontFamily.Serif, fontSize = T.font2xl.sp, lineHeight = (T.font2xl * 1.15).sp),
        titleMedium = TextStyle(fontSize = T.fontMd.sp, fontWeight = FontWeight.SemiBold),
        bodyLarge = TextStyle(fontSize = T.fontBase.sp, lineHeight = (T.fontBase * 1.5).sp),
        bodyMedium = TextStyle(fontSize = T.fontSm.sp, lineHeight = (T.fontSm * 1.5).sp),
    ),
    content = content,
)
