package za.co.dielys.data.sync

import androidx.room.withTransaction
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import za.co.dielys.data.FakePushTokens
import za.co.dielys.data.FakeSweeps
import za.co.dielys.data.FakeSyncPrefs
import za.co.dielys.data.FixedDevice
import za.co.dielys.data.RecordingScheduler
import za.co.dielys.data.SteppingClock
import za.co.dielys.data.directExecutor
import za.co.dielys.data.inMemoryDatabase
import za.co.dielys.data.local.ListEntity
import za.co.dielys.data.local.SessionSignal

/**
 * Which lists have a socket, and when they stop having one.
 *
 * None of this is required for a change to arrive — the catch-up pull is what
 * makes that true (F5.6) — so the assertions are about not holding connections
 * nobody is looking at, and about letting go of them the moment there is no
 * session behind them.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class SyncSocketsTest {
    private val api = FakeSyncApi()
    private val db = inMemoryDatabase(directExecutor)
    private val applier = ChangeApplier(db)
    private val engine =
        SyncEngine(
            db,
            api,
            applier,
            FakePushTokens(),
            FakeSweeps(),
            SteppingClock(),
            FakeSyncPrefs(),
        )
    private val sockets = FakeListSockets()
    private val signal = FakeSessionSignal()
    private val scheduler = RecordingScheduler()
    private val session =
        ListSocketSession(sockets, FakeTokens(), FixedDevice("device-a"), db, applier, engine)

    @After
    fun close() = db.close()

    @Test
    fun `one socket per list, and none at all with nobody looking`() =
        runTest {
            know("list-a", "list-b")
            val supervisor = SyncSockets(session, db, signal, scheduler, backgroundScope)
            signal.set(true)

            supervisor.start()
            runCurrent()
            assertEquals(emptyList<String>(), sockets.opened.map { it.listId })

            supervisor.onForeground()
            runCurrent()
            assertEquals(listOf("list-a", "list-b"), sockets.opened.map { it.listId })
        }

    /**
     * The list somebody else created and invited this account to. Nothing tells
     * the supervisor about it: discovery writes the row and the query emits.
     */
    @Test
    fun `a list that turns up later gets a socket without being announced`() =
        runTest {
            know("list-a")
            val supervisor = signedInAndLooking()

            know("list-b")
            runCurrent()

            assertEquals(listOf("list-a", "list-b"), sockets.opened.map { it.listId })
            assertFalse(requireNotNull(sockets.last("list-a")).closed.isCompleted)
            supervisor.onBackground()
        }

    @Test
    fun `signing out closes every socket at once`() =
        runTest {
            know("list-a", "list-b")
            signedInAndLooking()

            signal.set(false)
            runCurrent()

            assertTrue(sockets.opened.all { it.closed.isCompleted })
        }

    /**
     * A rotation takes the only Activity down and puts it straight back up. Doing
     * that to every socket on every rotation would be a reconnect and a catch-up
     * pull for nothing.
     */
    @Test
    fun `a rotation does not cost the socket, but pocketing the phone does`() =
        runTest {
            know("list-a")
            val supervisor = signedInAndLooking()
            val socket = requireNotNull(sockets.last("list-a"))

            supervisor.onBackground()
            supervisor.onForeground()
            advanceTimeBy(SETTLED_MILLIS)
            runCurrent()

            assertFalse("the rotation should have been ridden out", socket.closed.isCompleted)
            assertEquals(1, sockets.opened.size)

            supervisor.onBackground()
            advanceTimeBy(SETTLED_MILLIS)
            runCurrent()

            assertTrue("going away for good closes it", socket.closed.isCompleted)
        }

    /**
     * A list made on this phone is not this account's, as far as the server
     * knows, until the drain has claimed it. A socket asked for before then is
     * refused with 403, which stops that list for good — so until 0.5.33 a list
     * made here had no socket until the app next came back to the foreground.
     */
    @Test
    fun `a list made on this phone gets its socket once its claim has landed, not before`() =
        runTest {
            signedInAndLooking()

            // As `DielysRepository.createList` writes them: one transaction.
            db.withTransaction {
                db.lists().upsert(ListEntity(id = "list-a", title = "Groceries", role = null))
                db.outbox().enqueue(OutboxFactory(SteppingClock()).claim("list-a"))
            }
            runCurrent()
            assertEquals(emptyList<String>(), sockets.opened.map { it.listId })

            assertEquals(SyncOutcome.Success, engine.sync())
            runCurrent()
            assertEquals(listOf("list-a"), sockets.opened.map { it.listId })
            assertFalse(requireNotNull(sockets.last("list-a")).closed.isCompleted)
        }

    /**
     * The sockets reopening catch up the lists this phone knows. A list made or
     * shared elsewhere in the meantime has no socket to arrive on, and a push
     * whose sync failed is sitting out a backoff — so coming back asks.
     */
    @Test
    fun `coming back to the app asks for a sync, and the first look does not`() =
        runTest {
            know("list-a")
            val supervisor = signedInAndLooking()
            // A cold start: `DielysApplication` has already asked.
            assertEquals(0, scheduler.nowRequests)

            supervisor.onBackground()
            advanceTimeBy(SETTLED_MILLIS)
            runCurrent()
            assertEquals("leaving asks for nothing", 0, scheduler.nowRequests)

            supervisor.onForeground()
            runCurrent()
            assertEquals(1, scheduler.nowRequests)
        }

    @Test
    fun `a rotation is not coming back`() =
        runTest {
            know("list-a")
            val supervisor = signedInAndLooking()

            supervisor.onBackground()
            // Seen going dark, and back before the grace period is up.
            runCurrent()
            supervisor.onForeground()
            advanceTimeBy(SETTLED_MILLIS)
            runCurrent()

            assertEquals(0, scheduler.nowRequests)
        }

    @Test
    fun `coming back signed out asks for nothing`() =
        runTest {
            val supervisor = signedInAndLooking()
            supervisor.onBackground()
            advanceTimeBy(SETTLED_MILLIS)
            signal.set(false)

            supervisor.onForeground()
            runCurrent()

            assertEquals(0, scheduler.nowRequests)
        }

    private suspend fun know(vararg ids: String) {
        for (id in ids) db.lists().upsert(ListEntity(id = id, title = "", role = null))
    }

    private fun TestScope.signedInAndLooking(): SyncSockets {
        val supervisor = SyncSockets(session, db, signal, scheduler, backgroundScope)
        signal.set(true)
        supervisor.start()
        supervisor.onForeground()
        runCurrent()
        return supervisor
    }

    private companion object {
        /** Comfortably past the grace period the supervisor holds a going-dark for. */
        const val SETTLED_MILLIS = 5_000L
    }
}

/** Signed in or not, movable from a test. */
class FakeSessionSignal : SessionSignal {
    private val state = MutableStateFlow(false)

    override val signedIn: StateFlow<Boolean> = state.asStateFlow()

    fun set(value: Boolean) {
        state.value = value
    }
}
