// What the tests share: the fixture files, a JSON value to compare them with,
// storage that is a dictionary, a clock, and a server small enough to hold in
// a test.
import Foundation

@testable import DielysCore
@testable import DielysStore

/// `protocol/fixtures/`, the files every client reads (F4). Found from this
/// file's own path, so the tests read the repository's one copy.
enum Fixtures {
    static let root = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // DielysCoreTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // DielysCore
        .deletingLastPathComponent()  // ios
        .deletingLastPathComponent()  // the repository
        .appendingPathComponent("protocol")
        .appendingPathComponent("fixtures")

    /// The `.json` files in one directory, by name, sorted. Empty when the
    /// directory is missing, and each suite has a test that fails on empty.
    static func names(in directory: String) -> [String] {
        let url = root.appendingPathComponent(directory)
        let all = (try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? []
        return all.filter { $0.hasSuffix(".json") }.sorted()
    }

    /// Everything directly under `protocol/fixtures/`, sorted.
    static func entries() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []).sorted()
    }

    static func data(_ path: String) throws -> Data {
        try Data(contentsOf: root.appendingPathComponent(path))
    }

    static func json(_ path: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: data(path))
    }
}

/// Any JSON, held so two documents can be compared by meaning, not by spelling.
enum JSONValue: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value):
            // A whole number is written as one, so `7` does not come back as `7.0`.
            if let whole = Int64(exactly: value) {
                try container.encode(whole)
            } else {
                try container.encode(value)
            }
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    subscript(key: String) -> JSONValue? {
        if case .object(let fields) = self { return fields[key] }
        return nil
    }

    var string: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    var int: Int? {
        if case .number(let value) = self { return Int(exactly: value) }
        return nil
    }

    var bool: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    var array: [JSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    var object: [String: JSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }

    /// This value read as a wire type, by way of its JSON.
    func decoded<T: Decodable>(as type: T.Type) throws -> T {
        try JSONDecoder().decode(T.self, from: JSONEncoder().encode(self))
    }

    /// What `value` looks like on the wire.
    static func encoding(_ value: some Encodable) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
    }
}

struct TestFailure: Error, CustomStringConvertible {
    let description: String

    init(_ description: String) {
        self.description = description
    }
}

/// What the app's database would hold: every batch folded in, readable back whole.
@MainActor
final class MemoryPersistence: TestStorage {
    private var lists: [String: LocalList] = [:]
    private var tasks: [String: TaskItem] = [:]
    private var cursors: [String: ListCursor] = [:]
    private var outbox: [String: OutboxRow] = [:]
    private var activity: [String: ActivityLine] = [:]
    /// Every batch as it arrived, so a test can see what was written together.
    private(set) var batches: [WriteBatch] = []

    func write(_ batch: WriteBatch) {
        batches.append(batch)
        for list in batch.putLists { lists[list.id] = list }
        for task in batch.putTasks { tasks[task.id] = task }
        for cursor in batch.putCursors { cursors[cursor.listId] = cursor }
        for row in batch.putOutbox { outbox[row.key] = row }
        for key in batch.deleteOutbox { outbox[key] = nil }
        for listId in batch.clearActivity {
            activity = activity.filter { $0.value.listId != listId }
        }
        for line in batch.putActivity { activity[line.key] = line }
        for listId in batch.forgetLists {
            activity = activity.filter { $0.value.listId != listId }
            lists[listId] = nil
            cursors[listId] = nil
            tasks = tasks.filter { $0.value.listId != listId }
        }
    }

    func snapshot() -> ReplicaData {
        ReplicaData(
            lists: Array(lists.values),
            tasks: Array(tasks.values),
            cursors: Array(cursors.values),
            outbox: Array(outbox.values),
            activity: Array(activity.values)
        )
    }
}

/// Storage a test can read back, as the app does when it starts.
@MainActor
protocol TestStorage: Persistence {
    func snapshot() -> ReplicaData
}

extension SQLiteStore: TestStorage {
    static let testOwner = "user-1"

    func snapshot() -> ReplicaData {
        // A test that cannot read its own database has nothing left to check.
        // swiftlint:disable:next force_try
        try! load(owner: Self.testOwner)
    }
}

extension ReplicaData {
    /// The same data in an order that does not depend on where it was kept.
    var sorted: ReplicaData {
        ReplicaData(
            lists: lists.sorted { $0.id < $1.id },
            tasks: tasks.sorted { $0.id < $1.id },
            cursors: cursors.sorted { $0.listId < $1.listId },
            outbox: outbox.sorted { $0.seq < $1.seq },
            activity: activity.sorted { $0.key < $1.key }
        )
    }
}

/// Writes every batch to two places.
@MainActor
final class Both: Persistence {
    private let first: any Persistence
    private let second: any Persistence

    init(_ first: any Persistence, _ second: any Persistence) {
        self.first = first
        self.second = second
    }

    func write(_ batch: WriteBatch) {
        first.write(batch)
        second.write(batch)
    }
}

/// A millisecond per read, so ids minted in a row sort in the order they were
/// made. Two tasks at the same position fall back to id order, and that must
/// not depend on how fast the test ran.
@MainActor
final class TestClock {
    private var milliseconds: Int64 = 1_760_000_000_000

    func tick() -> Int64 {
        defer { milliseconds += 1 }
        return milliseconds
    }
}

/// Time that passes when a test says so. `fire` runs the oldest wait that has
/// not been cancelled, and says how long it was asked to wait.
@MainActor
final class ManualTimers: Timers {
    final class Entry: TimerHandle {
        let milliseconds: Int
        let repeats: Bool
        let work: @MainActor () -> Void
        var cancelled = false

        init(milliseconds: Int, repeats: Bool, work: @escaping @MainActor () -> Void) {
            self.milliseconds = milliseconds
            self.repeats = repeats
            self.work = work
        }

        func cancel() { cancelled = true }
    }

    private var entries: [Entry] = []

    /// The waits still standing, in the order they were asked for.
    var pending: [Int] {
        entries.filter { !$0.cancelled }.map(\.milliseconds)
    }

    func after(milliseconds: Int, _ work: @escaping @MainActor () -> Void) -> any TimerHandle {
        let entry = Entry(milliseconds: milliseconds, repeats: false, work: work)
        entries.append(entry)
        return entry
    }

    func every(milliseconds: Int, _ work: @escaping @MainActor () -> Void) -> any TimerHandle {
        let entry = Entry(milliseconds: milliseconds, repeats: true, work: work)
        entries.append(entry)
        return entry
    }

    /// Runs the oldest standing wait. A repeating one stays; a single one is spent.
    @discardableResult
    func fire() -> Int? {
        entries.removeAll { $0.cancelled }
        guard let entry = entries.first else { return nil }
        if !entry.repeats { entries.removeFirst() }
        entry.work()
        return entry.milliseconds
    }

    /// Runs the oldest standing wait of exactly this length. False when there is none.
    @discardableResult
    func fire(milliseconds: Int) -> Bool {
        entries.removeAll { $0.cancelled }
        guard let at = entries.firstIndex(where: { $0.milliseconds == milliseconds }) else { return false }
        let entry = entries[at]
        if !entry.repeats { entries.remove(at: at) }
        entry.work()
        return true
    }
}

/// A server small enough to hold in a test: a changelog per list with a seq,
/// an idempotency map that answers a resend with the original result, and
/// switches for the ways a network fails. The Swift counterpart of the web
/// client's `fakeServer.ts` and Android's `FakeSyncApi.kt`.
///
/// Not the server: that has its own suite against the real runtime. This is
/// what makes "the network went away mid-drain" one boolean in a test.
@MainActor
final class FakeServer: SyncAPI {
    struct Unreachable: Error {}

    var offline = false
    var refuse: APIError?
    /// Applies the next mutation and then loses the answer: an app killed
    /// mid-drain, or a connection that dropped after the server committed (H3.4, H3.10).
    var loseNextResponse = false
    /// Refuses the next mutation with a 400, which no retry can fix.
    var rejectNextMutation = false
    var pageSize = 500
    private(set) var changelogs: [String: [ChangeEnvelope]] = [:]
    private(set) var members: [String: Membership] = [:]
    /// The order lists were claimed in, which is the order memberships are answered in.
    private var memberOrder: [String] = []
    private(set) var sentKeys: [String] = []
    /// How often each was asked, so a test can tell a targeted pull from a full sync.
    private(set) var membershipsCalls = 0
    private(set) var changesCalls: [String] = []
    private(set) var positionRequests: [SetListPositionRequest] = []
    private(set) var notifyRequests: [SetListNotifyRequest] = []
    /// Lists the server has no recorded head for (`maxSeq` nil).
    var noHead: Set<String> = []
    private var seen: [String: MutationAck] = [:]
    private var clock: Int64 = 0

    private func check() throws {
        if offline { throw Unreachable() }
        if let refuse { throw refuse }
    }

    func memberships() async throws -> [Membership] {
        try check()
        membershipsCalls += 1
        return memberOrder.compactMap { listId in
            guard var membership = members[listId] else { return nil }
            membership.maxSeq = noHead.contains(listId) ? nil : (changelogs[listId]?.count ?? 0)
            return membership
        }
    }

    func changes(listId: String, since: Int) async throws -> CatchUpResponse {
        try check()
        changesCalls.append(listId)
        let log = changelogs[listId] ?? []
        let after = log.filter { $0.seq > since }
        let page = Array(after.prefix(pageSize))
        return CatchUpResponse(
            listId: listId,
            since: since,
            changes: page,
            maxSeq: log.count,
            truncated: after.count > page.count
        )
    }

    func claim(listId: String) async throws {
        try check()
        addMember(listId)
    }

    /// Puts this account on a list without a claim, as an accepted invite would.
    func addMember(_ listId: String, role: MembershipRole = .owner) {
        if members[listId] == nil { memberOrder.append(listId) }
        members[listId] = Membership(
            listId: listId,
            role: role,
            position: nil,
            memberCount: 1,
            maxSeq: nil,
            notify: []
        )
        changelogs[listId] = changelogs[listId] ?? []
    }

    /// Somebody else is on the list too, and this account asked to hear of these changes.
    func share(_ listId: String, notify: [NotifyEvent]) {
        members[listId]?.memberCount = 2
        members[listId]?.notify = notify
    }

    /// A notification choice on a list nobody else is on, which the app does
    /// not offer but a stale answer could carry.
    func setNotifyForTest(_ listId: String, _ events: [NotifyEvent]) {
        members[listId]?.notify = events
    }

    /// The owner took this account off the list.
    func removeMember(_ listId: String) {
        members[listId] = nil
        memberOrder.removeAll { $0 == listId }
    }

    func setListPosition(_ request: SetListPositionRequest) async throws {
        try check()
        positionRequests.append(request)
        members[request.listId]?.position = request.position
    }

    func setListNotify(_ request: SetListNotifyRequest) async throws {
        try check()
        notifyRequests.append(request)
        members[request.listId]?.notify = request.events
    }

    func mutate(listId: String, mutation: Mutation) async throws -> MutationAck {
        try check()
        sentKeys.append(mutation.idempotencyKey)
        if rejectNextMutation {
            rejectNextMutation = false
            throw APIError(status: 400, code: "malformed")
        }
        if var previous = seen[mutation.idempotencyKey] {
            previous.duplicate = true
            return previous
        }
        if members[listId] == nil { throw APIError(status: 403, code: "forbidden") }
        let change = record(listId, mutation)
        let ack = MutationAck(idempotencyKey: mutation.idempotencyKey, change: change, duplicate: false)
        seen[mutation.idempotencyKey] = ack
        if loseNextResponse {
            loseNextResponse = false
            throw Unreachable()
        }
        return ack
    }

    /// Another device's edit, straight into the changelog. `author` is the
    /// account that made it: this one unless a test says otherwise.
    @discardableResult
    func record(_ listId: String, _ mutation: Mutation, author: String? = "me") -> ChangeEnvelope {
        var log = changelogs[listId] ?? []
        let updatedAt = Timestamp.iso8601(milliseconds: 1_790_000_000_000 + clock * 1000)
        clock += 1
        let existing = log.last { $0.entity.id == mutation.entityId }?.entity

        let entity: ChangeEnvelope.Entity
        switch mutation.patch {
        case .task(let patch):
            var task: TaskItem
            if case .task(let known) = existing {
                task = known
            } else {
                task = TaskItem(
                    id: mutation.entityId,
                    listId: listId,
                    title: "",
                    done: false,
                    starred: false,
                    position: "a0",
                    deletedAt: nil,
                    updatedAt: updatedAt
                )
            }
            if let title = patch.title { task.title = title }
            if let done = patch.done { task.done = done }
            if let starred = patch.starred { task.starred = starred }
            if let position = patch.position { task.position = position }
            if let deletedAt = patch.deletedAt { task.deletedAt = deletedAt }
            task.updatedAt = updatedAt
            entity = .task(task)
        case .list(let patch):
            var list: TaskList
            if case .list(let known) = existing {
                list = known
            } else {
                list = TaskList(
                    id: mutation.entityId,
                    title: "",
                    backgroundPhotoUrl: nil,
                    archived: false,
                    deletedAt: nil,
                    updatedAt: updatedAt
                )
            }
            if let title = patch.title { list.title = title }
            if let url = patch.backgroundPhotoUrl { list.backgroundPhotoUrl = url }
            if let archived = patch.archived { list.archived = archived }
            if let deletedAt = patch.deletedAt { list.deletedAt = deletedAt }
            list.updatedAt = updatedAt
            entity = .list(list)
        }

        let change = ChangeEnvelope(
            seq: log.count + 1,
            listId: listId,
            idempotencyKey: mutation.idempotencyKey,
            deviceId: mutation.deviceId,
            serverTimestamp: updatedAt,
            authorUserId: author,
            entity: entity
        )
        log.append(change)
        changelogs[listId] = log
        return change
    }
}

/// One device with real logic and a fake server, for tests that are not scenarios.
@MainActor
final class Device {
    let server: FakeServer
    let storage = MemoryPersistence()
    let clock = TestClock()
    let timers = ManualTimers()
    let replica: Replica
    let repository: Repository
    private(set) var engine: SyncEngine

    /// - Parameter also: a second place every write goes, so a test can hold
    ///   real storage to what the dictionary says it should contain.
    init(
        server: FakeServer = FakeServer(),
        deviceId: String = "this-device",
        also: (any Persistence)? = nil
    ) {
        self.server = server
        let storage = storage
        let replica = Replica(persistence: also.map { Both(storage, $0) } ?? storage)
        let clock = clock
        self.replica = replica
        engine = SyncEngine(replica: replica, api: server, timers: timers, jitter: { 1 })
        repository = Repository(replica: replica, deviceId: deviceId, onCommit: {}, now: { clock.tick() })
    }

    /// A new engine over the same replica, as after the app was started again.
    func restartEngine() {
        engine = SyncEngine(replica: replica, api: server, timers: timers, jitter: { 1 })
    }

    /// Waits for a requested run, and anything it started, to finish.
    func settle() async {
        for _ in 0..<50 { await Task.yield() }
        while engine.isRunning { await Task.yield() }
        for _ in 0..<50 { await Task.yield() }
    }

    /// The tasks of a list that are not deleted, in order, by title.
    func titles(in listId: String) -> [String] {
        Ordering.sorted(replica.tasks(in: listId).filter { $0.deletedAt == nil }).map(\.title)
    }

    /// Another device's task, straight into the server's changelog.
    @discardableResult
    func theirTask(
        _ id: String, in listId: String, _ patch: TaskPatch, by author: String? = "me"
    ) -> ChangeEnvelope {
        theirKeys += 1
        return server.record(
            listId,
            Mutation(
                listId: listId,
                idempotencyKey: "their-key-\(theirKeys)",
                deviceId: "other-device",
                entityId: id,
                patch: .task(patch)
            ),
            author: author
        )
    }

    /// A list this account is on that another device made and named.
    func theirList(_ id: String, title: String) {
        server.addMember(id, role: .member)
        theirKeys += 1
        server.record(
            id,
            Mutation(
                listId: id,
                idempotencyKey: "their-key-\(theirKeys)",
                deviceId: "other-device",
                entityId: id,
                patch: .list(ListPatch(title: title))
            )
        )
    }

    private var theirKeys = 0
}
