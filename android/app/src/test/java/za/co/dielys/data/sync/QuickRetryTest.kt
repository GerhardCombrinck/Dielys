package za.co.dielys.data.sync

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import za.co.dielys.data.DeviceStack

/**
 * What a sync run does about a network that drops under it.
 *
 * `WorkManager` waits thirty seconds before it tries a failed run again. A phone
 * changing from Wi-Fi to mobile data fails a request and is fine a second later,
 * so the run tries again itself first: at once, then after five seconds. Seen on
 * 0.5.32 as a list deleted in the browser staying on an open phone for 38
 * seconds.
 *
 * Each run here has nothing to send, so it makes exactly one call before it
 * fails: the memberships request. That is what the call counts below count.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class QuickRetryTest {
    private val api = FakeSyncApi()
    private val devices = mutableListOf<DeviceStack>()

    @After
    fun close() = devices.forEach { it.close() }

    @Test
    fun `a run that got no answer is tried again at once`() =
        runTest {
            val alice = syncedDevice()
            api.dropNextCalls = 1

            assertEquals(SyncOutcome.Success, alice.engine.syncWithQuickRetry())

            assertEquals("without waiting", 0L, currentTime)
        }

    @Test
    fun `and once more five seconds later`() =
        runTest {
            val alice = syncedDevice()
            // The first attempt and the immediate one both land in the gap.
            api.dropNextCalls = 2

            assertEquals(SyncOutcome.Success, alice.engine.syncWithQuickRetry())

            assertEquals(QUICK_RETRY_MILLIS.last(), currentTime)
        }

    @Test
    fun `a network that stays away is handed back after three attempts`() =
        runTest {
            val alice = syncedDevice()
            val before = api.calls
            api.online = false

            val outcome = alice.engine.syncWithQuickRetry()

            assertTrue("WorkManager's backoff takes it from here", outcome is SyncOutcome.Retry)
            assertEquals(3, api.calls - before)
            assertEquals(QUICK_RETRY_MILLIS.sum(), currentTime)
        }

    /** It answered. Asking again straight away is the last thing it needs. */
    @Test
    fun `a server that answered with an error is not asked again`() =
        runTest {
            val alice = syncedDevice()
            val before = api.calls
            api.down = true

            val outcome = alice.engine.syncWithQuickRetry()

            assertTrue(outcome is SyncOutcome.Retry)
            assertEquals(1, api.calls - before)
            assertEquals(0L, currentTime)
        }

    @Test
    fun `a session that is over is not retried at all`() =
        runTest {
            val alice = syncedDevice()
            val before = api.calls
            api.unauthorized = true

            val outcome = alice.engine.syncWithQuickRetry()

            assertTrue(outcome is SyncOutcome.SessionExpired)
            assertEquals(1, api.calls - before)
        }

    /** What the user made is still sent exactly once, however many runs it took (F5.2). */
    @Test
    fun `an edit queued behind a dropped connection lands once`() =
        runTest {
            val alice = syncedDevice()
            val groceries = alice.repo.createList("Groceries")
            alice.repo.addTask(groceries, "Milk")
            api.dropNextCalls = 1

            assertEquals(SyncOutcome.Success, alice.engine.syncWithQuickRetry())

            val bob = device("device-b")
            assertEquals(SyncOutcome.Success, bob.engine.sync())
            assertEquals(
                listOf("Milk"),
                bob.db
                    .tasks()
                    .inList(groceries)
                    .map { it.title },
            )
        }

    private suspend fun syncedDevice(): DeviceStack {
        val stack = device("device-a")
        assertEquals(SyncOutcome.Success, stack.engine.sync())
        return stack
    }

    private fun device(id: String) = DeviceStack(api, id).also { devices += it }
}
