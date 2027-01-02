package za.co.dielys.ui.tasks

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import za.co.dielys.data.DielysRepository
import za.co.dielys.data.ListAccents
import za.co.dielys.data.local.DoneSectionPrefs
import za.co.dielys.data.local.ListEntity
import za.co.dielys.data.local.ListWithAccent
import za.co.dielys.data.local.NewTaskPlacement
import za.co.dielys.data.local.TaskEntity
import za.co.dielys.data.notify.ListNotifications
import za.co.dielys.domain.Clock
import za.co.dielys.domain.Uuid7
import javax.inject.Inject

/**
 * The list as it is shown: still to do on top, in the order the household chose,
 * and the completed ones underneath.
 *
 * Nothing here sorts by starred. A star *writes a position* instead — it moves
 * the row to the top once, as an edit both phones agree on (F5.5) — so a row that
 * is later dragged somewhere else stays where it was dragged. Sorting by the flag
 * would make dragging a starred row pointless.
 *
 * [loaded] is false until Room has answered for this list: the board before
 * that is not an empty list, it is no list yet, and the screen draws the two
 * differently (#65).
 */
data class TaskBoard(
    val active: List<TaskEntity> = emptyList(),
    val done: List<TaskEntity> = emptyList(),
    val loaded: Boolean = false,
) {
    val isEmpty: Boolean get() = active.isEmpty() && done.isEmpty()
}

/** One list's palette index (#57), or null while it has none — the screen falls
 *  back to the hashed colour for those. [listId] is what tells this list's
 *  answer from the previous one's; see [TaskListViewModel.accent]. */
data class ListAccent(
    val listId: String,
    val index: Int?,
)

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class TaskListViewModel
    @Inject
    constructor(
        private val repo: DielysRepository,
        private val accents: ListAccents,
        private val clock: Clock,
        private val doneSection: DoneSectionPrefs,
        placement: NewTaskPlacement,
        private val notifications: ListNotifications,
        private val chime: TickChime,
    ) : ViewModel() {
        private val listId = MutableStateFlow<String?>(null)

        /** Where a new task lands — a device setting, read live rather than
         *  snapshotted, so flipping it in Settings takes effect immediately on a
         *  screen already open. */
        val newItemsOnTop: StateFlow<Boolean> = placement.newItemsOnTop

        val list: StateFlow<ListEntity?> =
            listId.filterNotNull().flatMapLatest { repo.observeList(it) }.asState(null)

        /**
         * This list's colour (#57), tagged with the list it belongs to.
         *
         * Tagged for the same reason [list] is compared against the screen's own
         * id: one retained ViewModel serves every list, so for a frame after
         * opening a different one this still holds the previous list's answer —
         * and a header that briefly wears the colour of the list you just left
         * is exactly the confusion the colour exists to prevent.
         */
        val accent: StateFlow<ListAccent?> =
            listId
                .filterNotNull()
                .flatMapLatest { id -> accents.observe(id).map { ListAccent(id, it) } }
                .asState(null)

        val board: StateFlow<TaskBoard> =
            listId
                .filterNotNull()
                .flatMapLatest { id ->
                    // A fresh empty frame on every switch, not just the very first
                    // subscription — otherwise opening list B renders list A's
                    // stale board (including its Done section) until Room answers,
                    // and animateItem() then animates that stale-to-real jump.
                    // Not loaded, so it is not mistaken for an empty list (#65).
                    flow {
                        emit(TaskBoard())
                        emitAll(
                            repo.observeTasks(id).map { tasks ->
                                TaskBoard(
                                    tasks.filterNot { it.done },
                                    tasks.filter { it.done },
                                    loaded = true,
                                )
                            },
                        )
                    }
                }.asState(TaskBoard())

        /**
         * Where a task on this list could be moved to: every other list still
         * in use, in the order the lists screen shows them. Archived ones are
         * left out — moving something onto a list that is put away would hide it.
         */
        val moveTargets: StateFlow<List<ListWithAccent>> =
            listId
                .filterNotNull()
                .flatMapLatest { id ->
                    repo.observeLists().map { lists ->
                        lists.filter { it.list.id != id && !it.list.archived }
                    }
                }.asState(emptyList())

        val pending: StateFlow<Int> = repo.observePendingCount().asState(0)
        val stuck: StateFlow<Int> = repo.observeStuckCount().asState(0)

        /** Called by the screen when it opens, and again on rotation. Idempotent. */
        fun open(id: String) {
            if (listId.value != id) listId.value = id
        }

        /**
         * The list is in front of somebody — opened, or come back to — so its
         * notification has said all it needs to (ADR 0012).
         */
        fun seen(id: String) {
            viewModelScope.launch { notifications.forget(id) }
        }

        /**
         * A new name for the list on screen, from a tap on its title. The same
         * write the lists screen's menu makes; a blank name changes nothing.
         */
        fun renameList(title: String) {
            val id = listId.value ?: return
            val trimmed = title.trim()
            if (trimmed.isEmpty()) return
            viewModelScope.launch { repo.renameList(id, trimmed) }
        }

        /**
         * Which kinds of change on this list to be notified about ([TaskActivityKind]
         * wire values). The whole set; empty turns it off.
         */
        fun setNotify(events: Set<String>) {
            val id = listId.value ?: return
            if (events.isNotEmpty()) notifications.switchOn()
            viewModelScope.launch { repo.setNotify(id, events) }
        }

        /** Local to this phone, not part of [board] — a Room read would also
         *  make it something the sync engine has to carry. */
        fun isDoneExpanded(listId: String): Boolean = doneSection.isExpanded(listId)

        fun setDoneExpanded(
            listId: String,
            expanded: Boolean,
        ) = doneSection.setExpanded(listId, expanded)

        /**
         * Mints the id up front and hands it back before the write lands, so the
         * screen can key a placeholder row under it — the same id Room's flow
         * will eventually carry, so what the screen renders is one continuous
         * item, not a placeholder later joined by a second, separate row.
         *
         * Null only if no list is open, which the screen cannot reach in
         * practice ([open] runs before the add bar does).
         */
        fun add(title: String): String? {
            val trimmed = title.trim()
            val listId = this.listId.value
            if (trimmed.isEmpty() || listId == null) return null
            val taskId = Uuid7.generate(clock.nowMillis())
            val atTop = newItemsOnTop.value
            viewModelScope.launch { repo.addTask(listId, trimmed, atTop, taskId) }
            return taskId
        }

        fun setDone(
            taskId: String,
            done: Boolean,
        ) {
            // On the tap, not when Room answers: the sound is for the gesture.
            if (done) chime.play()
            viewModelScope.launch { repo.setDone(taskId, done) }
        }

        fun setStarred(
            taskId: String,
            starred: Boolean,
        ) {
            viewModelScope.launch { repo.setStarred(taskId, starred) }
        }

        fun rename(
            taskId: String,
            title: String,
        ) {
            val trimmed = title.trim()
            if (trimmed.isEmpty()) return
            viewModelScope.launch { repo.renameTask(taskId, trimmed) }
        }

        fun delete(taskId: String) {
            viewModelScope.launch { repo.deleteTask(taskId) }
        }

        /** Onto another list, landing where a new item would there (ADR 0015). */
        fun moveToList(
            taskId: String,
            targetListId: String,
        ) {
            val atTop = newItemsOnTop.value
            viewModelScope.launch { repo.moveTaskToList(taskId, targetListId, atTop) }
        }

        /**
         * One row is written and nothing else (F5.5). [afterId] and [beforeId] are
         * the rows the moved one landed between, read off the order the drag
         * produced; null on either side means an end of the list.
         */
        fun move(
            taskId: String,
            afterId: String?,
            beforeId: String?,
        ) {
            viewModelScope.launch { repo.moveTask(taskId, afterId, beforeId) }
        }

        private fun <T> Flow<T>.asState(initial: T): StateFlow<T> =
            stateIn(viewModelScope, SharingStarted.WhileSubscribed(KEEP_ALIVE_MILLIS), initial)

        private companion object {
            const val KEEP_ALIVE_MILLIS = 5_000L
        }
    }
