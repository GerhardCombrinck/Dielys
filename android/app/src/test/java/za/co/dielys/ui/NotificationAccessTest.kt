package za.co.dielys.ui

import android.Manifest
import android.app.Application
import android.os.Looper
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper

/** When the app asks to show notifications at start-up (ADR 0012), and where
 * Settings sends somebody who said no. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class NotificationAccessTest {
    private val permission = Manifest.permission.POST_NOTIFICATIONS
    private val activity =
        Robolectric.buildActivity(ComponentActivity::class.java).setup().get()

    private fun show(wanted: Boolean) {
        activity.setContent { AskForNotifications(wanted) }
        ShadowLooper.idleMainLooper()
        shadowOf(Looper.getMainLooper()).idle()
    }

    @Test
    fun `asks when a list has notifications on and nobody has asked on this phone`() {
        show(wanted = true)

        assertArrayEquals(
            arrayOf(permission),
            shadowOf(activity).lastRequestedPermission?.requestedPermissions,
        )
    }

    @Test
    fun `does not ask when no list has notifications on`() {
        show(wanted = false)

        assertNull(shadowOf(activity).lastRequestedPermission)
    }

    @Test
    fun `does not ask when they are already allowed`() {
        shadowOf(activity.application).grantPermissions(permission)

        show(wanted = true)

        assertNull(shadowOf(activity).lastRequestedPermission)
    }

    @Test
    fun `leaves somebody who said no alone`() {
        shadowOf(activity.packageManager).setShouldShowRequestPermissionRationale(permission, true)

        show(wanted = true)

        assertNull(shadowOf(activity).lastRequestedPermission)
    }

    @Test
    fun `opens this app's page in the phone's notification settings`() {
        openNotificationSettings(activity)

        val opened = shadowOf(activity).nextStartedActivity
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, opened.action)
        assertEquals(activity.packageName, opened.getStringExtra(Settings.EXTRA_APP_PACKAGE))
    }
}
