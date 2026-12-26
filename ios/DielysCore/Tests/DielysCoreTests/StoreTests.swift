// The SQLite store, held to the dictionary the other tests use as storage:
// after the same writes, a file that is closed and opened again must give back
// exactly what the dictionary holds.
import Foundation
import Testing

@testable import DielysCore
@testable import DielysStore

@MainActor
@Suite("The SQLite store")
struct StoreTests {
    /// A database file of this test's own, removed when the test ends.
    private final class TempFile {
        let path: String

        init() {
            path = FileManager.default.temporaryDirectory
                .appendingPathComponent("dielys-\(UUID().uuidString).sqlite").path
        }

        deinit {
            for suffix in ["", "-wal", "-shm"] {
                try? FileManager.default.removeItem(atPath: path + suffix)
            }
        }
    }

    private let owner = SQLiteStore.testOwner

    /// A device that has made lists and tasks, synced, heard from someone
    /// else, left a list and still has an edit queued.
    private func busyDevice(writingTo store: SQLiteStore) async throws -> Device {
        let device = Device(also: store)
        let groceries = device.repository.createList(title: "Groceries")
        let chores = device.repository.createList(title: "Chores")
        try device.repository.addTask(to: groceries, title: "Milk", atTop: false)
        try device.repository.addTask(to: groceries, title: "Brood — witbrood 🍞", atTop: true)
        try device.repository.addTask(to: chores, title: "Sweep", atTop: false)
        #expect(await device.engine.sync() == .success)

        device.theirTask("their-task", in: groceries, TaskPatch(title: "Eggs", position: "a5"))
        device.theirList("their-list", title: "Holiday")
        #expect(await device.engine.sync() == .success)
        device.repository.setNotify(groceries, events: [.added, .checked])

        // Taken off a list: it is forgotten, with its tasks and its cursor.
        device.server.removeMember(chores)
        #expect(await device.engine.sync() == .success)

        // Still queued when the app is closed.
        device.server.offline = true
        try device.repository.addTask(to: groceries, title: "Butter", atTop: false)
        device.repository.renameList(groceries, title: "Inkopies")
        _ = await device.engine.sync()
        return device
    }

    @Test("a file closed and opened again gives back everything, and only that")
    func reopen() async throws {
        let file = TempFile()
        var store: SQLiteStore? = try SQLiteStore(path: file.path)
        #expect(try #require(store).load(owner: owner) == ReplicaData())
        let device = try await busyDevice(writingTo: try #require(store))
        let expected = device.storage.snapshot().sorted
        #expect(!expected.lists.isEmpty)
        #expect(!expected.tasks.isEmpty)
        #expect(!expected.cursors.isEmpty)
        #expect(expected.outbox.count >= 2)
        store = nil

        let reopened = try SQLiteStore(path: file.path)
        #expect(try reopened.load(owner: owner).sorted == expected)
    }

    @Test("a replica started from the file carries on where the last one stopped")
    func carriesOn() async throws {
        let file = TempFile()
        let first = try SQLiteStore(path: file.path)
        _ = try first.load(owner: owner)
        let device = try await busyDevice(writingTo: first)
        let pending = device.replica.pendingCount
        #expect(pending >= 2)

        let store = try SQLiteStore(path: file.path)
        let replica = Replica(persistence: store)
        replica.load(try store.load(owner: owner))
        #expect(replica.pendingCount == pending)
        device.server.offline = false
        #expect(await SyncEngine(replica: replica, api: device.server).sync() == .success)

        #expect(replica.pendingCount == 0)
        #expect(try store.load(owner: owner).outbox.isEmpty)
        let titles = replica.allLists().compactMap { $0.list?.title }
        #expect(titles.contains("Inkopies"))
    }

    @Test("the outbox comes back oldest first")
    func outboxOrder() async throws {
        let store = try SQLiteStore(path: ":memory:")
        _ = try store.load(owner: owner)
        let device = Device(also: store)
        let listId = device.repository.createList(title: "Groceries")
        for title in ["one", "two", "three", "four"] {
            try device.repository.addTask(to: listId, title: title, atTop: false)
        }

        let rows = try store.load(owner: owner).outbox
        #expect(rows.count == device.replica.pendingCount)
        #expect(rows.map(\.seq) == rows.map(\.seq).sorted())
        #expect(rows.first?.kind == .claim)
    }

    @Test("a file that holds somebody else's lists is emptied before it is read")
    func anotherAccount() async throws {
        let file = TempFile()
        let store = try SQLiteStore(path: file.path)
        _ = try store.load(owner: owner)
        _ = try await busyDevice(writingTo: store)
        #expect(try store.owner() == owner)

        #expect(try store.load(owner: "somebody-else") == ReplicaData())
        #expect(try store.owner() == "somebody-else")
        // And it stays theirs: the first account does not get it back either.
        #expect(try SQLiteStore(path: file.path).load(owner: owner) == ReplicaData())
    }

    @Test("signing out leaves nothing in the file")
    func erase() async throws {
        let file = TempFile()
        let store = try SQLiteStore(path: file.path)
        _ = try store.load(owner: owner)
        _ = try await busyDevice(writingTo: store)

        try store.erase()

        #expect(try store.owner() == nil)
        for table in ["meta", "lists", "tasks", "cursors", "outbox"] {
            let count = try store.count(table)
            #expect(count == 0, "\(table)")
        }
    }

    @Test("a batch is written whole or not at all (F5.7, F5.8)")
    func atomic() throws {
        let store = try SQLiteStore(path: ":memory:")
        _ = try store.load(owner: owner)
        var failures = 0
        store.onWriteFailed = { _ in failures += 1 }
        var batch = WriteBatch()
        batch.putCursors = [ListCursor(listId: "l1", cursor: 3)]
        store.write(batch)

        // The cursor would move, and then the batch fails on its last row.
        var broken = WriteBatch()
        broken.putCursors = [ListCursor(listId: "l1", cursor: 9)]
        broken.putOutbox = [
            OutboxRow(key: "k1", seq: 1, kind: .claim, listId: "l1", entityId: "l1", body: nil, dead: nil)
        ]
        try store.breakOutbox()
        store.write(broken)

        #expect(failures == 1)
        #expect(try store.load(owner: owner).cursors == [ListCursor(listId: "l1", cursor: 3)])
    }

    @Test("an empty batch writes nothing, and a new file is at the current schema")
    func schema() throws {
        let file = TempFile()
        let store = try SQLiteStore(path: file.path)
        store.write(WriteBatch())
        #expect(try store.schemaVersion() == SQLiteStore.schemaVersion)
        // Opening it again does not try to make the tables a second time.
        #expect(try SQLiteStore(path: file.path).schemaVersion() == SQLiteStore.schemaVersion)
    }

    @Test("a file that cannot be opened is an error, not a crash")
    func cannotOpen() {
        #expect(throws: SQLiteError.self) {
            _ = try SQLiteStore(path: "/no/such/folder/dielys.sqlite")
        }
    }
}
