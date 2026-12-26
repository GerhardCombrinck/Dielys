// Plays the scenarios every client shares (`protocol/fixtures/scenarios/`,
// ADR 0022) against this client's real replica, repository and sync engine.
// Only the server is a fake. The web client runs the same files in
// `web/src/data/scenarios.test.ts` and Android in `SharedScenariosTest.kt`; a
// scenario that passes there and fails here is a difference between the
// clients, which is the thing these exist to find.
//
// The step vocabulary is `protocol/src/scenario.ts`. A step this runner does
// not know throws, so a new kind of step cannot be skipped by accident.
//
// Each scenario is played twice: with storage that is a dictionary, and with
// the SQLite store the app uses, so "the app is killed and started again"
// really does read everything back from a database.
import Testing

@testable import DielysCore
@testable import DielysStore

@Suite("The scenarios every client shares (ADR 0022)")
@MainActor
struct ScenarioTests {
    @Test("finds the scenario files")
    func findsTheFiles() {
        #expect(!Fixtures.names(in: "scenarios").isEmpty)
    }

    @Test(
        "this client does what the scenario says",
        arguments: Fixtures.names(in: "scenarios"),
        StorageKind.allCases
    )
    func scenario(_ file: String, _ kind: StorageKind) async throws {
        let scenario = try Fixtures.json("scenarios/\(file)")
        guard let steps = scenario["steps"]?.array else {
            throw TestFailure("\(file) has no steps")
        }
        let runner = ScenarioRunner(storage: try kind.make())
        for (index, step) in steps.enumerated() {
            try await runner.play(step, at: "\(file) on \(kind.rawValue), step \(index + 1)")
        }
    }
}

enum StorageKind: String, CaseIterable, Sendable {
    case memory
    case sqlite

    @MainActor
    func make() throws -> any TestStorage {
        switch self {
        case .memory: MemoryPersistence()
        case .sqlite: try SQLiteStore(path: ":memory:")
        }
    }
}

/// One device and one fake server, for the length of one scenario.
@MainActor
private final class ScenarioRunner {
    private static let deviceId = "this-device"

    private let server = FakeServer()
    private let storage: any TestStorage
    private let clock = TestClock()
    private var replica: Replica
    private var repository: Repository
    private var engine: SyncEngine
    private var lists: [String: String] = [:]
    private var tasks: [String: String] = [:]
    private var theirKeys = 0

    init(storage: any TestStorage) {
        self.storage = storage
        let replica = Replica(persistence: storage)
        // Nothing is stored yet; for SQLite this is also what claims the file.
        replica.load(storage.snapshot())
        let clock = clock
        self.replica = replica
        repository = Repository(
            replica: replica,
            deviceId: Self.deviceId,
            onCommit: {},
            now: { clock.tick() }
        )
        engine = SyncEngine(replica: replica, api: server)
    }

    func play(_ step: JSONValue, at: String) async throws {
        if step["do"] != nil {
            try act(step)
        } else if step["server"] != nil {
            try setServer(step)
        } else if step["theirs"] != nil {
            try theirs(step)
        } else if let expected = step["sync"]?.string {
            let outcome = await engine.sync()
            #expect(outcome.rawValue == expected, "\(at): sync")
        } else if step["restart"] != nil {
            restart()
        } else if step["deliver"] != nil {
            try deliver(step, at: at)
        } else if let expected = step["expect"] {
            try check(expected, at: at)
        } else {
            throw TestFailure("\(at): a step this runner does not know: \(step)")
        }
    }

    // MARK: - Steps

    private func act(_ step: JSONValue) throws {
        let action = try text(step, "do")
        switch action {
        case "createList":
            lists[try text(step, "as")] = repository.createList(title: try text(step, "title"))
        case "renameList":
            repository.renameList(try list(text(step, "list")), title: try text(step, "title"))
        case "addTask":
            tasks[try text(step, "as")] = try repository.addTask(
                to: list(text(step, "list")),
                title: text(step, "title"),
                atTop: step["top"]?.bool ?? false
            )
        case "renameTask":
            repository.renameTask(try task(text(step, "task")), title: try text(step, "title"))
        case "setDone":
            try repository.setDone(task(text(step, "task")), done: flag(step, "done"))
        case "setStarred":
            try repository.setStarred(task(text(step, "task")), starred: flag(step, "starred"))
        case "deleteTask":
            repository.deleteTask(try task(text(step, "task")))
        default:
            throw TestFailure("an action this runner does not know: \(action)")
        }
    }

    private func setServer(_ step: JSONValue) throws {
        let mode = try text(step, "server")
        switch mode {
        case "offline": server.offline = true
        case "online": server.offline = false
        case "loseNextResponse": server.loseNextResponse = true
        case "rejectNextMutation": server.rejectNextMutation = true
        case "sessionExpired": server.refuse = APIError(status: 401, code: "unauthorized")
        case "pageSize":
            guard let size = step["size"]?.int else { throw TestFailure("pageSize needs a size") }
            server.pageSize = size
        default:
            throw TestFailure("a server mode this runner does not know: \(mode)")
        }
    }

    /// Another device's edit, straight into the server's changelog.
    private func theirs(_ step: JSONValue) throws {
        let listId = try list(text(step, "list"))
        guard let patch = step["patch"] else { throw TestFailure("theirs needs a patch") }
        theirKeys += 1
        let key = "their-key-\(theirKeys)"
        let kind = try text(step, "theirs")
        switch kind {
        case "list":
            server.record(
                listId,
                Mutation(
                    listId: listId,
                    idempotencyKey: key,
                    deviceId: "other-device",
                    entityId: listId,
                    patch: .list(try patch.decoded(as: ListPatch.self))
                )
            )
        case "task":
            let alias = try text(step, "task")
            let entityId = tasks[alias] ?? "their-task-\(alias)"
            tasks[alias] = entityId
            server.record(
                listId,
                Mutation(
                    listId: listId,
                    idempotencyKey: key,
                    deviceId: "other-device",
                    entityId: entityId,
                    patch: .task(try patch.decoded(as: TaskPatch.self))
                )
            )
        default:
            throw TestFailure("theirs is a task or a list, not: \(kind)")
        }
    }

    /// The app is killed and started again: everything is read back from storage.
    private func restart() {
        let clock = clock
        replica = Replica(persistence: storage)
        replica.load(storage.snapshot())
        repository = Repository(
            replica: replica,
            deviceId: Self.deviceId,
            onCommit: {},
            now: { clock.tick() }
        )
        engine = SyncEngine(replica: replica, api: server)
    }

    private func deliver(_ step: JSONValue, at: String) throws {
        let listId = try list(text(step, "list"))
        guard let seq = step["deliver"]?.int,
            let change = server.changelogs[listId]?.first(where: { $0.seq == seq })
        else { throw TestFailure("\(at): the server has no such change") }
        let outcome = replica.apply(change)
        #expect(outcome.rawValue == step["outcome"]?.string, "\(at): deliver")
    }

    // MARK: - Expectations

    private func check(_ expected: JSONValue, at: String) throws {
        if let wanted = expected["lists"]?.array {
            let titles = replica.allLists().compactMap { local -> String? in
                guard let list = local.list, list.deletedAt == nil else { return nil }
                return list.title
            }
            #expect(titles.sorted() == wanted.compactMap(\.string).sorted(), "\(at): lists")
        }
        for (alias, wanted) in expected["tasks"]?.object ?? [:] {
            try checkTasks(alias, wanted.array ?? [], at: "\(at): tasks in \"\(alias)\"")
        }
        if let pending = expected["pending"]?.int {
            #expect(replica.pendingCount == pending, "\(at): pending")
        }
        if let stuck = expected["stuck"]?.int {
            #expect(replica.stuckCount == stuck, "\(at): stuck")
        }
        for (alias, cursor) in expected["cursor"]?.object ?? [:] {
            #expect(replica.cursor(try list(alias)) == cursor.int, "\(at): cursor of \"\(alias)\"")
        }
        if let wanted = expected["server"] {
            try checkServer(wanted, at: at)
        }
    }

    /// The tasks that are not deleted, by position and then id: the order of
    /// the data, which is what a scenario lists.
    private func checkTasks(_ alias: String, _ wanted: [JSONValue], at: String) throws {
        let shown = Ordering.sorted(replica.tasks(in: try list(alias)).filter { $0.deletedAt == nil })
        let titles = wanted.map { $0.string ?? $0["title"]?.string ?? "" }
        #expect(shown.map(\.title) == titles, "\(at)")
        for (index, task) in wanted.enumerated() where index < shown.count {
            if let done = task["done"]?.bool {
                #expect(shown[index].done == done, "\(at), \"\(shown[index].title)\" done")
            }
            if let starred = task["starred"]?.bool {
                #expect(shown[index].starred == starred, "\(at), \"\(shown[index].title)\" starred")
            }
        }
    }

    private func checkServer(_ wanted: JSONValue, at: String) throws {
        for (alias, count) in wanted["changes"]?.object ?? [:] {
            let held = server.changelogs[try list(alias)]?.count ?? 0
            #expect(held == count.int, "\(at): server changes in \"\(alias)\"")
        }
        if let received = wanted["mutationsReceived"]?.int {
            #expect(server.sentKeys.count == received, "\(at): mutations received")
        }
        if let distinct = wanted["distinctKeys"]?.int {
            #expect(Set(server.sentKeys).count == distinct, "\(at): distinct keys")
        }
    }

    // MARK: - Reading a step

    private func list(_ alias: String) throws -> String {
        guard let id = lists[alias] else { throw TestFailure("no list \"\(alias)\"") }
        return id
    }

    private func task(_ alias: String) throws -> String {
        guard let id = tasks[alias] else { throw TestFailure("no task \"\(alias)\"") }
        return id
    }

    private func text(_ step: JSONValue, _ key: String) throws -> String {
        guard let value = step[key]?.string else { throw TestFailure("a step needs \"\(key)\"") }
        return value
    }

    private func flag(_ step: JSONValue, _ key: String) throws -> Bool {
        guard let value = step[key]?.bool else { throw TestFailure("a step needs \"\(key)\"") }
        return value
    }
}
