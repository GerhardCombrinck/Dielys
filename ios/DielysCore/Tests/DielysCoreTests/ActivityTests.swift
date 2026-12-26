// What somebody else did on a shared list, and whether this account asked to
// hear about it (ADR 0012). The Swift counterpart of Android's
// `TaskActivityTest` and `ListActivityTest`: the same cases, so the two phones
// notify about the same things.
import Foundation
import Testing

@testable import DielysCore
@testable import DielysStore

@Suite("Naming a task change (ADR 0012)")
struct ClassifyTests {
    private func facts(
        _ title: String = "Milk", done: Bool = false, starred: Bool = false, deleted: Bool = false
    ) -> TaskFacts {
        TaskFacts(title: title, done: done, starred: starred, deleted: deleted)
    }

    @Test("a task this phone never had is added")
    func added() {
        #expect(classifyTaskChange(before: nil, after: facts()) == .added)
    }

    @Test("a task made and deleted before this phone saw it is nothing")
    func neverSeen() {
        #expect(classifyTaskChange(before: nil, after: facts(deleted: true)) == nil)
    }

    @Test("ticking and unticking are both a tick")
    func checked() {
        #expect(classifyTaskChange(before: facts(), after: facts(done: true)) == .checked)
        #expect(classifyTaskChange(before: facts(done: true), after: facts()) == .checked)
    }

    @Test("a rename or a star is a change")
    func updated() {
        #expect(classifyTaskChange(before: facts(), after: facts("Oat milk")) == .updated)
        #expect(classifyTaskChange(before: facts(), after: facts(starred: true)) == .updated)
    }

    @Test("gone wins over ticked, and ticked over renamed")
    func order() {
        #expect(
            classifyTaskChange(before: facts(), after: facts("Oat milk", done: true, deleted: true))
                == .deleted)
        #expect(classifyTaskChange(before: facts(), after: facts("Oat milk", done: true)) == .checked)
    }

    @Test("a move, and anything after a delete, is nothing")
    func nothing() {
        // Position is not among the facts: a task that only moved compares equal.
        #expect(classifyTaskChange(before: facts(), after: facts()) == nil)
        #expect(classifyTaskChange(before: facts(deleted: true), after: facts("Back")) == nil)
        #expect(classifyTaskChange(before: facts(deleted: true), after: facts(deleted: true)) == nil)
    }
}

@MainActor
@Suite("Recording what somebody else did (ADR 0012)")
struct ActivityTests {
    private let list = "list-shared"
    private let partner = "user-partner"

    /// A device signed in as "me", on a shared list it has already caught up
    /// on, subscribed to `notify`, with the app in the background.
    private func device(
        notify: [NotifyEvent] = NotifyEvent.allCases, also: (any Persistence)? = nil
    ) async -> Device {
        let device = Device(also: also)
        device.replica.accountUserId = "me"
        device.theirList(list, title: "Groceries")
        device.server.share(list, notify: notify)
        _ = await device.engine.sync()
        return device
    }

    private func kinds(_ device: Device) -> [NotifyEvent] {
        device.replica.activity(in: list).map(\.kind)
    }

    @Test("somebody else adding an item is recorded, with who and what")
    func recordsAnAdd() async {
        let device = await device()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()

        #expect(
            device.replica.activity(in: list) == [
                ActivityLine(
                    listId: list, taskId: "task-1", kind: .added, title: "Milk",
                    authorUserId: partner, seq: 2)
            ])
        #expect(device.replica.listsWithNews() == [list])
    }

    @Test("it is written in the same batch as the change itself")
    func sameWrite() async throws {
        let device = await device()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()

        let batch = try #require(device.storage.batches.last { !$0.putActivity.isEmpty })
        #expect(batch.putTasks.map(\.id) == ["task-1"])
        #expect(batch.putCursors == [ListCursor(listId: list, cursor: 2)])
    }

    @Test("this account's own edit on another device is not news")
    func ownEdit() async {
        let device = await device()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: "me")
        _ = await device.engine.sync()
        #expect(device.replica.activity(in: list).isEmpty)
    }

    @Test("a change with no author is unknown, not somebody else")
    func noAuthor() async {
        let device = await device()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: nil)
        _ = await device.engine.sync()
        #expect(device.replica.activity(in: list).isEmpty)
    }

    @Test("nothing is recorded before this device knows who it is signed in as")
    func unknownAccount() async {
        let device = await device()
        device.replica.accountUserId = nil
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()
        #expect(device.replica.activity(in: list).isEmpty)
    }

    @Test("nothing is recorded while the app is on screen")
    func onScreen() async {
        let device = await device()
        device.replica.isOnScreen = true
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()
        #expect(device.replica.activity(in: list).isEmpty)
    }

    @Test("only the kinds this account subscribed to are recorded")
    func subscribedKinds() async {
        let device = await device(notify: [.checked])
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()
        #expect(device.replica.activity(in: list).isEmpty)

        device.theirTask("task-1", in: list, TaskPatch(done: true), by: partner)
        _ = await device.engine.sync()
        #expect(kinds(device) == [.checked])
    }

    @Test("a list nobody else is on has no news")
    func notShared() async {
        let device = Device()
        device.replica.accountUserId = "me"
        device.theirList(list, title: "Mine")
        device.server.setNotifyForTest(list, NotifyEvent.allCases)
        _ = await device.engine.sync()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()
        #expect(device.replica.activity(in: list).isEmpty)
    }

    @Test("a list's first pull is history, not news, on every page of it")
    func firstPullIsQuiet() async {
        let device = Device()
        device.replica.accountUserId = "me"
        device.theirList(list, title: "Groceries")
        device.server.share(list, notify: NotifyEvent.allCases)
        for index in 1...5 {
            device.theirTask("task-\(index)", in: list, TaskPatch(title: "Item \(index)"), by: partner)
        }
        device.server.pageSize = 2

        _ = await device.engine.sync()
        #expect(device.replica.cursor(list) == 6)
        #expect(device.replica.activity(in: list).isEmpty)

        // What comes after it is news.
        device.theirTask("task-6", in: list, TaskPatch(title: "Item 6"), by: partner)
        _ = await device.engine.sync()
        #expect(device.replica.activity(in: list).map(\.title) == ["Item 6"])
    }

    @Test("a change that arrives over a socket is recorded like any other")
    func overASocket() async {
        let device = await device()
        let change = device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        await device.engine.receive(change)
        #expect(kinds(device) == [.added])
    }

    @Test("three renames while the phone slept are one line with the last name")
    func oneLinePerTaskAndKind() async {
        let device = await device()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()
        device.replica.clearActivity(list)

        for title in ["Oat milk", "Soy milk", "Almond milk"] {
            device.theirTask("task-1", in: list, TaskPatch(title: title), by: partner)
        }
        _ = await device.engine.sync()

        #expect(device.replica.activity(in: list).map(\.title) == ["Almond milk"])
        #expect(device.replica.activity(in: list).map(\.seq) == [5])
    }

    @Test("lines come back oldest first, and different kinds of one task are separate lines")
    func order() async {
        let device = await device()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        device.theirTask("task-2", in: list, TaskPatch(title: "Bread"), by: partner)
        device.theirTask("task-1", in: list, TaskPatch(done: true), by: partner)
        _ = await device.engine.sync()

        #expect(kinds(device) == [.added, .added, .checked])
        #expect(device.replica.activity(in: list).map(\.taskId) == ["task-1", "task-2", "task-1"])
    }

    @Test("a shown line is not news again until the task changes again")
    func posted() async {
        let device = await device()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()

        device.replica.markActivityPosted(list)
        #expect(device.replica.listsWithNews().isEmpty)
        // Still there, for the notification to be rewritten with.
        #expect(device.replica.activity(in: list).map(\.posted) == [true])

        device.theirTask("task-2", in: list, TaskPatch(title: "Bread"), by: partner)
        _ = await device.engine.sync()
        #expect(device.replica.listsWithNews() == [list])
        #expect(device.replica.activity(in: list).map(\.posted) == [true, false])
    }

    @Test("opening the list forgets what its notification said")
    func cleared() async {
        let device = await device()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()

        device.replica.clearActivity(list)
        #expect(device.replica.activity(in: list).isEmpty)
        #expect(device.storage.snapshot().activity.isEmpty)
    }

    @Test("a list this account is taken off takes its lines with it")
    func forgotten() async {
        let device = await device()
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()

        device.server.removeMember(list)
        _ = await device.engine.sync()
        #expect(device.replica.list(list) == nil)
        #expect(device.replica.activity(in: list).isEmpty)
        #expect(device.storage.snapshot().activity.isEmpty)
    }

    @Test("the database holds what memory holds, through every step, and after a restart")
    func stored() async throws {
        let store = try SQLiteStore(path: ":memory:")
        _ = try store.load(owner: SQLiteStore.testOwner)
        let device = await device(also: store)

        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        device.theirTask("task-2", in: list, TaskPatch(title: "Bread"), by: partner)
        _ = await device.engine.sync()
        #expect(store.snapshot().sorted == device.storage.snapshot().sorted)
        #expect(store.snapshot().activity.count == 2)

        device.replica.markActivityPosted(list)
        device.theirTask("task-1", in: list, TaskPatch(done: true), by: partner)
        _ = await device.engine.sync()
        #expect(store.snapshot().sorted == device.storage.snapshot().sorted)

        // The app was killed and started again: the lines are still there.
        let restarted = Replica(persistence: NoPersistence())
        restarted.load(store.snapshot())
        #expect(restarted.activity(in: list) == device.replica.activity(in: list))
        #expect(restarted.listsWithNews() == [list])

        device.replica.clearActivity(list)
        #expect(store.snapshot().activity.isEmpty)
    }

    @Test("cleared and written to in one write keeps what was written after")
    func clearThenWrite() async throws {
        let store = try SQLiteStore(path: ":memory:")
        _ = try store.load(owner: SQLiteStore.testOwner)
        let device = await device(also: store)
        device.theirTask("task-1", in: list, TaskPatch(title: "Milk"), by: partner)
        _ = await device.engine.sync()

        let next = device.theirTask("task-2", in: list, TaskPatch(title: "Bread"), by: partner)
        device.replica.transact {
            device.replica.clearActivity(list)
            device.replica.apply(next)
        }

        #expect(device.replica.activity(in: list).map(\.title) == ["Bread"])
        #expect(store.snapshot().activity.map(\.title) == ["Bread"])
        #expect(device.storage.snapshot().activity.map(\.title) == ["Bread"])
    }
}
