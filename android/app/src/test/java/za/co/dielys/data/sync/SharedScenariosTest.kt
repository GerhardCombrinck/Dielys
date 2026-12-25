package za.co.dielys.data.sync

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import za.co.dielys.Fixtures
import za.co.dielys.data.DeviceStack
import za.co.dielys.data.remote.DielysJson
import za.co.dielys.data.remote.ErrorCode
import za.co.dielys.data.remote.ListMutation
import za.co.dielys.data.remote.ListPatch
import za.co.dielys.data.remote.Mutation
import za.co.dielys.data.remote.TaskMutation
import za.co.dielys.data.remote.TaskPatch

/**
 * Plays the scenarios every client shares (`protocol/fixtures/scenarios/`,
 * ADR 0022) against this app's real Room database, repository and sync engine.
 * Only the server is a fake. The web client runs the same files in
 * `web/src/data/scenarios.test.ts`; a scenario that passes there and fails here
 * is a difference between the clients, which is the thing these exist to find.
 *
 * The step vocabulary is `protocol/src/scenario.ts`. A step this runner does not
 * know throws, so a new kind of step cannot be skipped by accident.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
class SharedScenariosTest(
    private val path: String,
) {
    private val api = FakeSyncApi()
    private val phone by lazy { DeviceStack(api, "this-device") }
    private lateinit var engine: SyncEngine
    private val lists = mutableMapOf<String, String>()
    private val tasks = mutableMapOf<String, String>()
    private var theirKeys = 0

    @After
    fun close() = phone.close()

    @Test
    fun `this app does what the scenario says`() =
        runTest {
            engine = phone.engine
            val scenario = Fixtures.json.parseToJsonElement(Fixtures.read(path)).jsonObject
            scenario.getValue("steps").jsonArray.forEachIndexed { index, step ->
                play(step.jsonObject, "step ${index + 1} $step")
            }
        }

    private suspend fun play(
        step: JsonObject,
        at: String,
    ) {
        when {
            "do" in step -> act(step)
            "server" in step -> setServer(step)
            "theirs" in step -> theirs(step)
            "sync" in step -> assertEquals(at, step.text("sync"), engine.sync().scenarioName())
            "restart" in step -> restart()
            "deliver" in step -> deliver(step, at)
            "expect" in step -> check(step.getValue("expect").jsonObject, at)
            else -> error("a step this runner does not know: $step")
        }
    }

    private suspend fun act(step: JsonObject) {
        val repo = phone.repo
        when (val action = step.text("do")) {
            "createList" -> lists[step.text("as")] = repo.createList(step.text("title"))
            "renameList" -> repo.renameList(list(step.text("list")), step.text("title"))
            "addTask" ->
                tasks[step.text("as")] =
                    repo.addTask(
                        listId = list(step.text("list")),
                        title = step.text("title"),
                        atTop = step["top"]?.jsonPrimitive?.boolean ?: false,
                    )
            "renameTask" -> repo.renameTask(task(step.text("task")), step.text("title"))
            "setDone" -> repo.setDone(task(step.text("task")), step.flag("done"))
            "setStarred" -> repo.setStarred(task(step.text("task")), step.flag("starred"))
            "deleteTask" -> repo.deleteTask(task(step.text("task")))
            else -> error("an action this runner does not know: $action")
        }
    }

    private fun setServer(step: JsonObject) {
        when (val mode = step.text("server")) {
            "offline" -> api.online = false
            "online" -> api.online = true
            "loseNextResponse" -> api.loseNextResponse = true
            "rejectNextMutation" -> api.rejectNextWith = ErrorCode.MALFORMED
            "sessionExpired" -> api.unauthorized = true
            "pageSize" -> api.pageSize = step.getValue("size").jsonPrimitive.int
            else -> error("a server mode this runner does not know: $mode")
        }
    }

    /** Another device's edit, straight into the server's changelog. */
    private fun theirs(step: JsonObject) {
        val listId = list(step.text("list"))
        val key = "their-key-${++theirKeys}"
        val patch = step.getValue("patch")
        val mutation: Mutation =
            when (val kind = step.text("theirs")) {
                "list" ->
                    ListMutation(
                        listId = listId,
                        idempotencyKey = key,
                        deviceId = OTHER_DEVICE,
                        entityId = listId,
                        patch =
                            DielysJson.wire.decodeFromJsonElement(ListPatch.serializer(), patch),
                    )
                "task" -> {
                    val alias = step.text("task")
                    TaskMutation(
                        listId = listId,
                        idempotencyKey = key,
                        deviceId = OTHER_DEVICE,
                        entityId = tasks.getOrPut(alias) { "their-task-$alias" },
                        patch =
                            DielysJson.wire.decodeFromJsonElement(TaskPatch.serializer(), patch),
                    )
                }
                else -> error("theirs is a task or a list, not: $kind")
            }
        api.otherDevice(mutation)
    }

    /** The app is killed and started again: a new engine over the same database. */
    private fun restart() {
        engine =
            SyncEngine(
                phone.db,
                api,
                phone.applier,
                phone.push,
                phone.sweeps,
                phone.clock,
                phone.syncPrefs,
            )
    }

    private suspend fun deliver(
        step: JsonObject,
        at: String,
    ) {
        val seq = step.getValue("deliver").jsonPrimitive.long
        val change =
            checkNotNull(api.changeAt(list(step.text("list")), seq)) {
                "the server has no change $seq"
            }
        assertEquals(at, step.text("outcome"), phone.applier.apply(change).scenarioName())
    }

    private suspend fun check(
        expected: JsonObject,
        at: String,
    ) {
        expected["lists"]?.let { want ->
            val titles =
                phone.db
                    .lists()
                    .all()
                    .map { it.title }
            assertEquals("$at: lists", want.jsonArray.map { it.text() }.sorted(), titles.sorted())
        }
        expected["tasks"]?.jsonObject?.forEach { (alias, want) ->
            checkTasks(alias, want.jsonArray, "$at: tasks in \"$alias\"")
        }
        checkOutbox(expected, at)
        expected["cursor"]?.jsonObject?.forEach { (alias, want) ->
            val cursor = phone.db.syncState().cursor(list(alias)) ?: 0L
            assertEquals("$at: cursor of \"$alias\"", want.jsonPrimitive.long, cursor)
        }
        expected["server"]?.let { checkServer(it.jsonObject, at) }
    }

    /** `inList` is the tasks that are not deleted, in position order: what a scenario lists. */
    private suspend fun checkTasks(
        alias: String,
        want: List<JsonElement>,
        where: String,
    ) {
        val shown = phone.db.tasks().inList(list(alias))
        assertEquals(where, want.map { it.title() }, shown.map { it.title })
        want.forEachIndexed { index, task ->
            if (task !is JsonObject) return@forEachIndexed
            val row = shown[index]
            task["done"]?.let { assertEquals("$where, done", it.jsonPrimitive.boolean, row.done) }
            task["starred"]?.let {
                assertEquals("$where, starred", it.jsonPrimitive.boolean, row.starred)
            }
        }
    }

    private suspend fun checkOutbox(
        expected: JsonObject,
        at: String,
    ) {
        val rows = phone.db.outbox().all()
        expected["pending"]?.let {
            assertEquals("$at: pending", it.jsonPrimitive.int, rows.count { row -> !row.dead })
        }
        expected["stuck"]?.let {
            assertEquals("$at: stuck", it.jsonPrimitive.int, rows.count { row -> row.dead })
        }
    }

    private fun checkServer(
        server: JsonObject,
        at: String,
    ) {
        server["changes"]?.jsonObject?.forEach { (alias, want) ->
            assertEquals(
                "$at: server changes in \"$alias\"",
                want.jsonPrimitive.int,
                api.changeCount(list(alias)),
            )
        }
        server["mutationsReceived"]?.let {
            assertEquals("$at: mutations received", it.jsonPrimitive.int, api.sentBodies.size)
        }
        server["distinctKeys"]?.let {
            val keys =
                api.sentBodies.map { body ->
                    DielysJson.wire.decodeFromString(Mutation.serializer(), body).idempotencyKey
                }
            assertEquals("$at: distinct keys", it.jsonPrimitive.int, keys.toSet().size)
        }
    }

    private fun list(alias: String): String = checkNotNull(lists[alias]) { "no list \"$alias\"" }

    private fun task(alias: String): String = checkNotNull(tasks[alias]) { "no task \"$alias\"" }

    companion object {
        private const val OTHER_DEVICE = "other-device"

        /** One test per file, found rather than listed, named by the file. */
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun scenarios(): List<Array<String>> = Fixtures.list("scenarios").map { arrayOf(it) }
    }
}

private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content

private fun JsonObject.flag(key: String): Boolean = getValue(key).jsonPrimitive.boolean

private fun JsonElement.text(): String = jsonPrimitive.content

/** A task in an expectation is its title, or an object carrying one. */
private fun JsonElement.title(): String = if (this is JsonObject) text("title") else text()

private fun SyncOutcome.scenarioName(): String =
    when (this) {
        SyncOutcome.Success -> "success"
        is SyncOutcome.Retry -> "retry"
        is SyncOutcome.SessionExpired -> "session-expired"
    }

private fun ApplyOutcome.scenarioName(): String =
    when (this) {
        ApplyOutcome.APPLIED -> "applied"
        ApplyOutcome.ALREADY_APPLIED -> "already-applied"
        ApplyOutcome.GAP -> "gap"
    }
