package za.co.dielys.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable

/** The redesign's fully-rounded pill for buttons and the new-list/add rows. */
val PillShape = RoundedCornerShape(percent = 50)

/**
 * A list's or an item's card. [CardRadius] is generated from `design/tokens.json`,
 * as `--radius-card` on `.list-row` and `.task-row` in the web client is, so a row
 * has the same corners on both. The drag lift rounds with it:
 * [androidx.compose.ui.graphics.GraphicsLayerScope.shape] is what the shadow is
 * cast from.
 */
val CardShape = RoundedCornerShape(CardRadius)

/**
 * The dark blue chrome the launcher icon already uses, so the app and its icon
 * are recognisably the same thing.
 *
 * Deliberately not `dynamicColorScheme`: Material You would repaint the app from
 * the phone's wallpaper, and the two phones in this household would then look
 * like two different apps.
 *
 * The colours themselves are in `Tokens.kt`, generated from `design/tokens.json`
 * at the repo root, which the web client's are generated from too (ADR 0022).
 */
private val LightColors =
    lightColorScheme(
        primary = LightRoles.Primary,
        onPrimary = LightRoles.OnPrimary,
        primaryContainer = LightRoles.PrimaryContainer,
        onPrimaryContainer = LightRoles.OnPrimaryContainer,
        secondary = LightRoles.Secondary,
        onSecondary = LightRoles.OnSecondary,
        background = LightRoles.Background,
        onBackground = LightRoles.OnBackground,
        surface = LightRoles.Surface,
        onSurface = LightRoles.OnSurface,
        error = LightRoles.Error,
    )

private val DarkColors =
    darkColorScheme(
        primary = DarkRoles.Primary,
        onPrimary = DarkRoles.OnPrimary,
        primaryContainer = DarkRoles.PrimaryContainer,
        onPrimaryContainer = DarkRoles.OnPrimaryContainer,
        secondary = DarkRoles.Secondary,
        onSecondary = DarkRoles.OnSecondary,
        background = DarkRoles.Background,
        onBackground = DarkRoles.OnBackground,
        surface = DarkRoles.Surface,
        onSurface = DarkRoles.OnSurface,
        error = DarkRoles.Error,
    )

@Composable
fun DielysTheme(
    dark: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (dark) DarkColors else LightColors,
        content = content,
    )
}
