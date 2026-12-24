package za.co.dielys.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import za.co.dielys.R
import za.co.dielys.data.local.ListEntity
import za.co.dielys.ui.TextPrompt
import za.co.dielys.ui.lists.displayTitle

/**
 * The open list's dot and name in the top bar. Tapping the name renames the
 * list, the same as Rename in its menu on the lists screen. Not on an archived
 * list, which does not change (ADR 0014), and not before Room has said which
 * list this is ([list] is null until then).
 */
@Composable
fun ListTitle(
    list: ListEntity?,
    accent: Color,
    onRename: (String) -> Unit,
) {
    var renaming by remember { mutableStateOf(false) }
    val renamable = list?.takeUnless { it.archived }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier =
            Modifier
                .clip(RoundedCornerShape(10.dp))
                .clickable(
                    enabled = renamable != null,
                    onClickLabel = stringResource(R.string.rename_list_title),
                    role = Role.Button,
                ) { renaming = true }
                .padding(top = 6.dp, bottom = 6.dp, end = 10.dp),
    ) {
        Box(modifier = Modifier.size(12.dp).background(accent, CircleShape))
        Text(
            list?.displayTitle(LocalContext.current) ?: "",
            modifier = Modifier.padding(start = 14.dp),
        )
    }

    if (renaming && renamable != null) {
        TextPrompt(
            title = stringResource(R.string.rename_list_title),
            label = stringResource(R.string.label_name),
            initial = renamable.title,
            onDismiss = { renaming = false },
            onConfirm = onRename,
        )
    }
}
