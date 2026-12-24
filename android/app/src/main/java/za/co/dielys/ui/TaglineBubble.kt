package za.co.dielys.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.unit.dp
import za.co.dielys.R

private val TailHeight = 6.dp
private val TailLeft = 12.dp
private val TailTip = 21.dp
private val TailRight = 23.dp
private val Corner = 10.dp

/**
 * The tagline, drawn as something said: a filled bubble whose tail points up at
 * the name above it. The same lockup as the web app's lists header.
 *
 * Always "Sit dit op die lys", whatever the app's language — it is the saying
 * the app is named after, not a description of it. The text carries its own
 * locale so TalkBack reads it as Afrikaans in an English app.
 */
@Composable
fun TaglineBubble(modifier: Modifier = Modifier) {
    val fill = MaterialTheme.colorScheme.secondary
    Text(
        stringResource(R.string.brand_saying),
        style = MaterialTheme.typography.labelMedium.copy(localeList = LocaleList("af")),
        fontWeight = FontWeight.Bold,
        color = MaterialTheme.colorScheme.onSecondary,
        maxLines = 1,
        modifier =
            modifier
                // Room for the tail, which is drawn above the bubble's own box.
                .padding(top = TailHeight)
                .drawBehind {
                    drawRoundRect(fill, cornerRadius = CornerRadius(Corner.toPx()))
                    // Leaning towards the name, and starting a pixel inside the
                    // bubble so no hairline shows between the two.
                    val tail =
                        Path().apply {
                            moveTo(TailLeft.toPx(), 1f)
                            lineTo(TailTip.toPx(), -TailHeight.toPx())
                            lineTo(TailRight.toPx(), 1f)
                            close()
                        }
                    drawPath(tail, fill)
                }.padding(horizontal = 10.dp, vertical = 3.dp),
    )
}
