package za.co.dielys.ui

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect

/** Whether Android still has to be asked before this app may show anything. */
fun needsNotificationPermission(context: Context): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
        PackageManager.PERMISSION_GRANTED

/**
 * Asks for the notification permission at start-up, once, when [wanted]: a
 * list's notifications were turned on with another phone, so the dialog that
 * asks has never been opened on this one (ADR 0012). Somebody who has already
 * said no is left alone; Settings says so and has the way back.
 */
@Composable
fun AskForNotifications(wanted: Boolean) {
    val context = LocalContext.current
    var asked by rememberSaveable { mutableStateOf(false) }
    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    LaunchedEffect(wanted) {
        if (!wanted || asked || !needsNotificationPermission(context)) return@LaunchedEffect
        asked = true
        val refused =
            context.findActivity()?.let {
                ActivityCompat.shouldShowRequestPermissionRationale(
                    it,
                    Manifest.permission.POST_NOTIFICATIONS,
                )
            } ?: true
        if (!refused) permission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}

/** Whether this phone shows the app's notifications. Read again on every
 * return to the screen, because it is changed in the phone's own settings. */
@Composable
fun notificationsAllowed(): Boolean {
    val context = LocalContext.current
    val manager = remember(context) { NotificationManagerCompat.from(context) }
    var allowed by remember { mutableStateOf(manager.areNotificationsEnabled()) }
    LifecycleResumeEffect(manager) {
        allowed = manager.areNotificationsEnabled()
        onPauseOrDispose {}
    }
    return allowed
}

/** This app's page in the phone's notification settings. */
fun openNotificationSettings(context: Context) {
    context.startActivity(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
    )
}

/** The Activity behind a Compose `LocalContext`, which is it or wraps it. */
fun Context.findActivity(): Activity? =
    generateSequence(this) { (it as? ContextWrapper)?.baseContext }
        .filterIsInstance<Activity>()
        .firstOrNull()
