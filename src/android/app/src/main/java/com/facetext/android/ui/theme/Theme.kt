package com.facetext.android.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

enum class ThemeMode { System, Light, Dark }

object FaceTextPalette {
    val LiveRed = Color(0xFFE11D48)
    val LiveGreen = Color(0xFF16A34A)
    val Berry = Color(0xFF7E22CE)
}

private val LightColors = lightColorScheme(
    primary = Color(0xFF004AC6),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFF2563EB),
    onPrimaryContainer = Color(0xFFEEEFFF),
    secondary = Color(0xFF495C95),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFACBFFF),
    onSecondaryContainer = Color(0xFF394C84),
    tertiary = Color(0xFF943700),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = Color(0xFFBC4800),
    onTertiaryContainer = Color(0xFFFFEDE6),
    error = Color(0xFFBA1A1A),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFFDAD6),
    onErrorContainer = Color(0xFF93000A),
    background = Color(0xFFFAF8FF),
    onBackground = Color(0xFF191B23),
    surface = Color(0xFFFAF8FF),
    onSurface = Color(0xFF191B23),
    surfaceVariant = Color(0xFFDFE1F4),
    onSurfaceVariant = Color(0xFF434655),
    outline = Color(0xFF737686),
    outlineVariant = Color(0xFFC3C6D7),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF3F3FE),
    surfaceContainer = Color(0xFFEDEDF9),
    surfaceContainerHigh = Color(0xFFE7E7F3),
    surfaceContainerHighest = Color(0xFFE1E2ED),
    inverseSurface = Color(0xFF2E3039),
    inverseOnSurface = Color(0xFFF0F0FB),
    inversePrimary = Color(0xFFB4C5FF),
    scrim = Color(0xFF000000),
)

private val DarkColors = darkColorScheme(
    primary = Color(0xFFB4C5FF),
    onPrimary = Color(0xFF002A78),
    primaryContainer = Color(0xFF2563EB),
    onPrimaryContainer = Color(0xFFEEEFFF),
    secondary = Color(0xFFB4C5FF),
    onSecondary = Color(0xFF182D63),
    secondaryContainer = Color(0xFF33467E),
    onSecondaryContainer = Color(0xFFA4B6F5),
    tertiary = Color(0xFFFFB596),
    onTertiary = Color(0xFF581E00),
    tertiaryContainer = Color(0xFFBC4800),
    onTertiaryContainer = Color(0xFFFFEDE6),
    error = Color(0xFFFFB4AB),
    onError = Color(0xFF690005),
    errorContainer = Color(0xFF93000A),
    onErrorContainer = Color(0xFFFFDAD6),
    background = Color(0xFF11131B),
    onBackground = Color(0xFFE1E2ED),
    surface = Color(0xFF11131B),
    onSurface = Color(0xFFE1E2ED),
    surfaceVariant = Color(0xFF434655),
    onSurfaceVariant = Color(0xFFC3C6D7),
    outline = Color(0xFF8D90A0),
    outlineVariant = Color(0xFF434655),
    surfaceContainerLowest = Color(0xFF0C0E16),
    surfaceContainerLow = Color(0xFF191B23),
    surfaceContainer = Color(0xFF1D1F27),
    surfaceContainerHigh = Color(0xFF282A32),
    surfaceContainerHighest = Color(0xFF32343D),
    inverseSurface = Color(0xFFE1E2ED),
    inverseOnSurface = Color(0xFF2E3039),
    inversePrimary = Color(0xFF0053DB),
    scrim = Color(0xFF000000),
)

@Composable
fun FaceTextTheme(
    themeMode: ThemeMode = ThemeMode.System,
    // Dynamic color off by default to match FaceText brand.
    dynamicColor: Boolean = false,
    content: @Composable () -> Unit,
) {
    val darkTheme = when (themeMode) {
        ThemeMode.System -> isSystemInDarkTheme()
        ThemeMode.Light -> false
        ThemeMode.Dark -> true
    }
    val colors = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            val ctx = androidx.compose.ui.platform.LocalContext.current
            if (darkTheme) androidx.compose.material3.dynamicDarkColorScheme(ctx) else androidx.compose.material3.dynamicLightColorScheme(ctx)
        }
        darkTheme -> DarkColors
        else -> LightColors
    }
    MaterialTheme(colorScheme = colors, content = content)
}
