// What the shared scenarios do not reach: the rules about one write, the
// membership answer, the list order, moving between lists, and when the engine
// asks the server and when it does not. The web client holds itself to the
// same rules in `replica.test.ts`, `repository.test.ts` and `syncEngine.test.ts`.
import Testing

@testable import DielysCore

@Suite("The replica")
@MainActor
struct ReplicaTests {
    @Test("an edit and its outbox row are one write (F5.7)")
    func oneWritePerCommit() throws {
        let device = Device()
        let list = device.repository.createList(title: "Groceries")
        let before = device.storage.batches.count
        try device.repository.addTask(to: list, title: "Milk", atTop: false)

        #expect(device.storage.batches.count == before + 1)
        let batch = try #require(device.storage.batches.last)
        #expect(batch.putTasks.map(\.title) == ["Milk"])
        #expect(batch.putOutbox.count == 1)
        #expect(batch.putOutbox.first?.entityId == batch.putTasks.first?.id)
    }

    @Test("a change and the cursor that covers it are one write (F5.8)")
    func cursorMovesWithTheChange() async throws {
        let device = Device()
        let list = device.repository.createList(title: "Groceries")
        #expect(await device.engine.sync() == .success)
        let change = device.theirTask("bread", in: list, TaskPatch(title: "Bread", position: "a0"))
        let before = device.storage.batches.count

        #expect(device.replica.apply(change) == .applied)
        #expect(device.storage.batches.count == before + 1)
        let batch = try #require(device.storage.batches.last)
        #expect(batch.putTasks.map(\.title) == ["Bread"])
        #expect(batch.putCursors == [ListCursor(listId: list, cursor: change.seq)])

        // Redelivery and a gap write nothing at all.
        #expect(device.replica.apply(change) == .alreadyApplied)
        var ahead = change
        ahead.seq += 5
        #expect(device.replica.apply(ahead) == .gap)
        #expect(device.storage.batches.count == before + 1)
        #expect(device.replica.cursor(list) == change.seq)
    }

    @Test("rows are offered oldest first")
    func oldestFirst() {
        let replica = Replica()
        for key in ["a", "b", "c"] {
            replica.commit(rows: [NewOutboxRow(key: key, kind: .task, listId: "l", entityId: key, body: nil)])
        }
        #expect(replica.nextPending()?.key == "a")
        replica.completeRow("a", ack: nil)
        #expect(replica.nextPending()?.key == "b")
    }

    @Test("a refused row is kept, but no longer offered")
    func refusedRowIsKept() {
        let replica = Replica()
        replica.commit(rows: [NewOutboxRow(key: "a", kind: .task, listId: "l", entityId: "t", body: nil)])
        replica.markDead("a", reason: "400 malformed")
        #expect(replica.nextPending() == nil)
        #expect(replica.pendingCount == 0)
        #expect(replica.stuckCount == 1)
    }

    @Test("nothing reaches storage once it is closed")
    func closed() throws {
        let device = Device()
        let list = device.repository.createList(title: "Groceries")
        let before = device.storage.batches.count
        device.replica.close()
        try device.repository.addTask(to: list, title: "Milk", atTop: false)
        #expect(device.storage.batches.count == before)
    }

    @Test("every write tells whoever is watching")
    func listeners() {
        let device = Device()
        var calls = 0
        let stop = device.replica.subscribe { calls += 1 }
        let version = device.replica.version
        device.repository.createList(title: "Groceries")
        #expect(calls == 1)
        #expect(device.replica.version > version)
        stop()
        device.repository.createList(title: "Hardware")
        #expect(calls == 1)
    }

    @Test("a list's membership half survives a change to the list itself (#68)")
    func membershipFieldsAreKept() async {
        let device = Device()
        device.theirList("shared", title: "Braai")
        #expect(await device.engine.sync() == .success)
        #expect(device.replica.list("shared")?.role == .member)

        device.server.record(
            "shared",
            Mutation(
                listId: "shared",
                idempotencyKey: "rename",
                deviceId: "other-device",
                entityId: "shared",
                patch: .list(ListPatch(title: "Braai Saturday"))
            )
        )
        #expect(await device.engine.sync() == .success)
        let known = device.replica.list("shared")
        #expect(known?.list?.title == "Braai Saturday")
        #expect(known?.role == .member)
        #expect(known?.rank == 0)
    }

    @Test("a queued drag and a queued notification choice beat an answer that has not seen them")
    func queuedChoicesAreKept() async throws {
        let device = Device()
        let list = device.repository.createList(title: "Groceries")
        #expect(await device.engine.sync() == .success)

        try device.repository.moveList(list, after: nil, before: nil)
        device.repository.setNotify(list, events: [.deleted])
        let position = try #require(device.replica.list(list)?.position)

        // The server's answer still says "no position, no notifications".
        device.replica.noteMemberships(try await device.server.memberships())
        #expect(device.replica.list(list)?.position == position)
        #expect(device.replica.list(list)?.notify == [.deleted])
    }

    @Test("an empty answer is told apart from not having asked")
    func emptyAnswer() {
        let replica = Replica()
        #expect(!replica.hasMemberships)
        replica.noteMemberships([])
        #expect(replica.hasMemberships)
    }
}

@Suite("What a person does")
@MainActor
struct RepositoryTests {
    @Test("an empty title makes nothing")
    func emptyTitle() throws {
        let device = Device()
        #expect(device.repository.createList(title: "   ") == "")
        let list = device.repository.createList(title: "  Groceries ")
        #expect(device.replica.list(list)?.list?.title == "Groceries")
        let pending = device.replica.pendingCount
        #expect(try device.repository.addTask(to: list, title: " \n", atTop: true) == "")
        #expect(device.replica.pendingCount == pending)
    }

    @Test("a new task at the top goes under the starred ones (#62)")
    func topIsUnderTheStars() throws {
        let device = Device()
        let list = device.repository.createList(title: "Groceries")
        try device.repository.addTask(to: list, title: "Milk", atTop: false)
        let bread = try device.repository.addTask(to: list, title: "Bread", atTop: false)
        try device.repository.setStarred(bread, starred: true)
        #expect(device.titles(in: list) == ["Bread", "Milk"])

        try device.repository.addTask(to: list, title: "Eggs", atTop: true)
        #expect(device.titles(in: list) == ["Bread", "Eggs", "Milk"])
    }

    @Test("a drag writes one row and leaves the neighbours alone (F5.5, H3.9)")
    func drag() throws {
        let device = Device()
        let list = device.repository.createList(title: "Groceries")
        let milk = try device.repository.addTask(to: list, title: "Milk", atTop: false)
        let bread = try device.repository.addTask(to: list, title: "Bread", atTop: false)
        let eggs = try device.repository.addTask(to: list, title: "Eggs", atTop: false)
        let pending = device.replica.pendingCount

        try device.repository.moveTask(eggs, after: milk, before: bread)
        #expect(device.titles(in: list) == ["Milk", "Eggs", "Bread"])
        #expect(device.replica.pendingCount == pending + 1)
        #expect(device.replica.task(milk)?.position == "a0")
        #expect(device.replica.task(bread)?.position == "a1")
    }

    @Test("moving to another list is a new task there and a tombstone here, in one write (ADR 0015)")
    func moveToAnotherList() throws {
        let device = Device()
        let groceries = device.repository.createList(title: "Groceries")
        let hardware = device.repository.createList(title: "Hardware")
        let nails = try device.repository.addTask(to: groceries, title: "Nails", atTop: false)
        try device.repository.addTask(to: hardware, title: "Screws", atTop: false)
        try device.repository.setStarred(nails, starred: true)
        let before = device.storage.batches.count

        let moved = try device.repository.moveTask(nails, toList: hardware, atTop: false)
        #expect(moved != nails)
        #expect(device.storage.batches.count == before + 1)
        #expect(device.titles(in: groceries).isEmpty)
        // The star came along, and a starred task goes to the very top.
        #expect(device.titles(in: hardware) == ["Nails", "Screws"])
        #expect(device.replica.task(moved)?.starred == true)
        #expect(device.replica.task(nails)?.deletedAt != nil)

        // Already there: nothing to do.
        #expect(try device.repository.moveTask(moved, toList: hardware, atTop: false) == "")
    }

    @Test("restoring a list can untick everything in the same write (ADR 0014)")
    func restore() async throws {
        let device = Device()
        let list = device.repository.createList(title: "Groceries")
        let milk = try device.repository.addTask(to: list, title: "Milk", atTop: false)
        try device.repository.addTask(to: list, title: "Bread", atTop: false)
        try device.repository.setDone(milk, done: true)
        device.repository.archiveList(list)
        #expect(device.replica.list(list)?.list?.archived == true)
        let before = device.storage.batches.count

        device.repository.restoreList(list, untick: true)
        #expect(device.storage.batches.count == before + 1)
        #expect(device.replica.list(list)?.list?.archived == false)
        #expect(device.replica.task(milk)?.done == false)

        // And the server ends up agreeing, archived as a value rather than a null.
        #expect(await device.engine.sync() == .success)
        #expect(device.replica.pendingCount == 0)
        #expect(device.replica.list(list)?.list?.archived == false)
        #expect(device.replica.task(milk)?.done == false)
    }

    @Test("the first drag of a list gives every list a place, in the order already shown")
    func firstListDrag() async throws {
        let device = Device()
        let a = device.repository.createList(title: "A")
        let b = device.repository.createList(title: "B")
        let c = device.repository.createList(title: "C")
        #expect(await device.engine.sync() == .success)
        #expect(Ordering.sorted(device.replica.allLists()).map(\.id) == [a, b, c])

        // C to the top.
        try device.repository.moveList(c, after: nil, before: a)
        #expect(Ordering.sorted(device.replica.allLists()).map(\.id) == [c, a, b])
        #expect(device.replica.allLists().allSatisfy { $0.position != nil })

        // It is this account's own order: sent as such, never as a list change.
        let changes = device.server.changelogs.values.map(\.count).reduce(0, +)
        #expect(await device.engine.sync() == .success)
        #expect(device.server.positionRequests.count == 3)
        #expect(device.server.changelogs.values.map(\.count).reduce(0, +) == changes)
        #expect(device.replica.pendingCount == 0)
        #expect(Ordering.sorted(device.replica.allLists()).map(\.id) == [c, a, b])
    }

    @Test("a notification choice is the whole set, in the settings order (ADR 0012)")
    func notify() async {
        let device = Device()
        let list = device.repository.createList(title: "Groceries")
        device.repository.setNotify(list, events: [.updated, .added])
        #expect(device.replica.list(list)?.notify == [.added, .updated])

        #expect(await device.engine.sync() == .success)
        #expect(device.server.notifyRequests.last?.events == [.added, .updated])
        #expect(device.replica.list(list)?.notify == [.added, .updated])
    }
}

@Suite("When the engine asks the server")
@MainActor
struct SyncEngineTests {
    @Test("a list shared with this account is found and pulled")
    func sharedList() async {
        let device = Device()
        device.theirList("shared", title: "Braai")
        device.theirTask("wors", in: "shared", TaskPatch(title: "Wors", position: "a0"))

        #expect(await device.engine.sync() == .success)
        #expect(device.replica.list("shared")?.list?.title == "Braai")
        #expect(device.replica.list("shared")?.role == .member)
        #expect(device.titles(in: "shared") == ["Wors"])
        #expect(device.replica.cursor("shared") == 2)
    }

    @Test("a list this account was taken off is forgotten, with its tasks (#60)")
    func removed() async {
        let device = Device()
        device.theirList("shared", title: "Braai")
        device.theirTask("wors", in: "shared", TaskPatch(title: "Wors", position: "a0"))
        #expect(await device.engine.sync() == .success)

        device.server.removeMember("shared")
        #expect(await device.engine.sync() == .success)
        #expect(device.replica.list("shared") == nil)
        #expect(device.replica.tasks(in: "shared").isEmpty)
        #expect(!device.replica.hasCursor("shared"))
    }

    @Test("a list made offline is not forgotten because the server has not heard of it")
    func madeOffline() async throws {
        let device = Device()
        device.theirList("shared", title: "Braai")
        #expect(await device.engine.sync() == .success)

        device.server.offline = true
        let mine = device.repository.createList(title: "Groceries")
        device.server.offline = false
        // The answer names only the shared list; ours is still in the outbox.
        device.replica.noteMemberships(try await device.server.memberships())
        #expect(device.replica.list(mine)?.list?.title == "Groceries")
    }

    @Test("a list is asked once, then not again until its head moves (ADR 0017)")
    func asksOnlyWhenBehind() async {
        let device = Device()
        device.theirList("shared", title: "Braai")
        device.theirList("quiet", title: "Quiet")
        device.server.noHead = ["quiet"]

        #expect(await device.engine.sync() == .success)
        #expect(device.server.changesCalls.sorted() == ["quiet", "shared"])

        #expect(await device.engine.sync() == .success)
        #expect(device.server.changesCalls.count == 2)

        device.theirTask("wors", in: "shared", TaskPatch(title: "Wors", position: "a0"))
        #expect(await device.engine.sync() == .success)
        #expect(device.server.changesCalls.count == 3)
        #expect(device.server.changesCalls.last == "shared")
    }

    @Test("after a restart every list is asked again, whatever the heads say")
    func sweepsAfterRestart() async {
        let device = Device()
        device.theirList("shared", title: "Braai")
        #expect(await device.engine.sync() == .success)
        #expect(await device.engine.sync() == .success)
        #expect(device.server.changesCalls.count == 1)

        device.restartEngine()
        #expect(await device.engine.sync() == .success)
        #expect(device.server.changesCalls.count == 2)
    }

    @Test("a signal that names a list pulls just that list (ADR 0017)")
    func signalForAList() async {
        let device = Device()
        device.theirList("shared", title: "Braai")
        #expect(await device.engine.sync() == .success)
        let memberships = device.server.membershipsCalls

        let change = device.theirTask("wors", in: "shared", TaskPatch(title: "Wors", position: "a0"))
        #expect(await device.engine.signal(.listChanged(listId: "shared", seq: change.seq)) == .success)
        #expect(device.titles(in: "shared") == ["Wors"])
        #expect(device.server.membershipsCalls == memberships)

        // A change it already has costs nothing at all.
        let pulls = device.server.changesCalls.count
        #expect(await device.engine.signal(.listChanged(listId: "shared", seq: change.seq)) == .success)
        #expect(device.server.changesCalls.count == pulls)
        #expect(device.server.membershipsCalls == memberships)
    }

    @Test("any other signal is answered with a full sync")
    func otherSignals() async {
        let device = Device()
        #expect(await device.engine.sync() == .success)

        // A list never heard of.
        device.theirList("shared", title: "Braai")
        #expect(await device.engine.signal(.listChanged(listId: "shared", seq: 1)) == .success)
        #expect(device.replica.list("shared")?.list?.title == "Braai")

        let memberships = device.server.membershipsCalls
        #expect(await device.engine.signal(.membershipsChanged) == .success)
        #expect(await device.engine.signal(.unknown(type: "settings-changed")) == .success)
        #expect(device.server.membershipsCalls == memberships + 2)
    }

    @Test("a signal whose pull fails says so, so that it can be tried again")
    func signalFails() async {
        let device = Device()
        device.theirList("shared", title: "Braai")
        #expect(await device.engine.sync() == .success)
        let change = device.theirTask("wors", in: "shared", TaskPatch(title: "Wors", position: "a0"))

        device.server.offline = true
        #expect(await device.engine.signal(.listChanged(listId: "shared", seq: change.seq)) == .retry)
        device.server.offline = false
        #expect(await device.engine.signal(.listChanged(listId: "shared", seq: change.seq)) == .success)
        #expect(device.titles(in: "shared") == ["Wors"])
    }

    @Test("a change pushed ahead of the cursor is not applied; the range is pulled (F5.6)")
    func pushedGap() async {
        let device = Device()
        device.theirList("shared", title: "Braai")
        #expect(await device.engine.sync() == .success)
        device.theirTask("wors", in: "shared", TaskPatch(title: "Wors", position: "a0"))
        let second = device.theirTask("pap", in: "shared", TaskPatch(title: "Pap", position: "a1"))

        await device.engine.receive(second)
        #expect(device.titles(in: "shared") == ["Wors", "Pap"])
        #expect(device.replica.cursor("shared") == second.seq)
    }

    @Test("once stopped, nothing more is sent")
    func stopped() async throws {
        let device = Device()
        let list = device.repository.createList(title: "Groceries")
        try device.repository.addTask(to: list, title: "Milk", atTop: false)
        let pending = device.replica.pendingCount

        device.engine.stop()
        #expect(await device.engine.sync() == .success)
        #expect(device.replica.pendingCount == pending)
        #expect(device.server.sentKeys.isEmpty)
    }

    @Test("what can succeed later is retried, and what cannot is parked")
    func classify() {
        #expect(SyncFailure.classify(FakeServer.Unreachable()) == .retry)
        #expect(SyncFailure.classify(APIError(status: 500, code: "internal")) == .retry)
        #expect(SyncFailure.classify(APIError(status: 408, code: "timeout")) == .retry)
        #expect(SyncFailure.classify(APIError(status: 429, code: "rate-limited")) == .retry)
        #expect(SyncFailure.classify(APIError(status: 401, code: "unauthorized")) == .sessionExpired)
        #expect(SyncFailure.classify(APIError(status: 400, code: "malformed")) == .rejected)
        #expect(SyncFailure.classify(APIError(status: 403, code: "forbidden")) == .rejected)
    }
}
