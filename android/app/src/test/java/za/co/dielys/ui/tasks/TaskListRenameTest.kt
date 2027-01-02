package za.co.dielys.ui.tasks

import androidx.lifecycle.viewModelScope
import app.cash.turbine.ReceiveTurbine
import app.cash.turbine.test
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import za.co.dielys.data.DeviceStack
import za.co.dielys.data.local.DoneSectionPrefs
import za.co.dielys.data.local.ListEntity
import za.co.dielys.data.local.NewTaskPlacement
import za.co.dielys.data.notify.ListNotifications
import za.co.dielys.data.sync.FakeSyncApi

/**
 * Renaming a list from inside it: a tap on the title in the top bar. In its own
 * class because [TaskListViewModelTest] is at the size limit, not because the
 * setup differs.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class TaskListRenameTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var phone: DeviceStack
    private lateinit var viewModel: TaskListViewModel

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        phone = DeviceStack(FakeSyncApi(), "device-a")
        viewModel =
            TaskListViewModel(
                phone.repo,
                phone.accents,
                phone.clock,
                object : DoneSectionPrefs {
                    override fun isExpanded(listId: String) = true

                    override fun setExpanded(
                        listId: String,
                        expanded: Boolean,
                    ) = Unit
                },
                object : NewTaskPlacement {
                    override val newItemsOnTop = MutableStateFlow(true)
                },
                object : ListNotifications {
                    override suspend fun forget(listId: String) = Unit

                    override fun switchOn() = Unit
                },
                object : TickChime {
                    override fun play() = Unit
                },
            )
    }

    @After
    fun tearDown() {
        // The same order as TaskListViewModelTest, for the same reason: what the
        // view model started has to be over before the database closes.
        runBlocking {
            viewModel.viewModelScope.coroutineContext.job
                .cancelAndJoin()
        }
        phone.close()
        Dispatchers.resetMain()
    }

    /**
     * It renames the list on screen and only that one, with the same local write
     * and queued mutation as Rename on the lists screen (F5.7).
     */
    @Test
    fun `renaming from inside the list renames the list on screen`() =
        runTest(dispatcher) {
            val open = phone.repo.createList("Groceries")
            val other = phone.repo.createList("Hardware")
            viewModel.open(open)
            val queuedBefore = queued()

            viewModel.list.test {
                awaitTitle("Groceries")
                viewModel.renameList("  Weekend braai  ")
                awaitTitle("Weekend braai")
            }

            assertEquals("Hardware", titleOf(other))
            assertEquals(queuedBefore + 1, queued())
        }

    @Test
    fun `a blank name leaves the list's name alone`() =
        runTest(dispatcher) {
            val open = phone.repo.createList("Groceries")
            viewModel.open(open)
            val queuedBefore = queued()

            viewModel.list.test {
                awaitTitle("Groceries")
                viewModel.renameList("   ")
                // A real rename after it, so there is something to wait for. Had
                // the blank one been written, it would be a second mutation.
                viewModel.renameList("Weekend braai")
                awaitTitle("Weekend braai")
            }

            assertEquals(queuedBefore + 1, queued())
        }

    @Test
    fun `renaming before a list is open does nothing`() =
        runTest(dispatcher) {
            val id = phone.repo.createList("Groceries")
            val queuedBefore = queued()

            viewModel.renameList("Weekend braai")

            assertEquals("Groceries", titleOf(id))
            assertEquals(queuedBefore, queued())
        }

    /** Skips what the screen showed on the way: the frame before Room answers,
     *  and any name in between. Times out if [title] never shows. */
    private suspend fun ReceiveTurbine<ListEntity?>.awaitTitle(title: String) {
        while (awaitItem()?.title != title) Unit
    }

    private suspend fun titleOf(id: String): String? =
        phone.db
            .lists()
            .find(id)
            ?.title

    private suspend fun queued(): Int =
        phone.db
            .outbox()
            .pending(LIMIT)
            .size

    private companion object {
        const val LIMIT = 20
    }
}
