// This device's copy of every list it can see, plus the outbox of edits the
// server has not acknowledged yet. The Swift port of the web client's
// `data/replica.ts`, which is the counterpart of Android's Room database and
// `ChangeApplier.kt`.
//
// Everything a screen shows is read from here, and every tap is written here
// first, synchronously, so the screen never waits on the network (docs/SYNC.md
// "local-first"). `SyncEngine` is what later makes the server agree.
//
// Memory is the working copy; `Persistence` is where it survives the app being
// killed. Every `transact` block becomes exactly one persistence write, which
// is how F5.7 (entity and outbox row commit together) and F5.8 (the cursor
// moves in the same write as the change it covers) hold here.
//
// Everything in this file runs on the main actor, as the web client's does on
// its one thread: a tap, a screen reading and an answer from the server never
// interleave inside a write.

/// A list as this device knows it: the changelog's half and the membership's half.
public struct LocalList: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    /// Nil until the changelog (or a create made here) has named it.
    public var list: TaskList?
    /// Nil for a list reached through its changelog before `/auth/memberships` answered.
    public var role: MembershipRole?
    /// This account's own order (PROTOCOL.md "Ordering the lists").
    public var position: String?
    public var memberCount: Int
    /// Which changes this account wants a notification for (ADR 0012).
    public var notify: [NotifyEvent]
    /// Where the last memberships answer put it: the server's tie-break for
    /// rows without a position, which this device cannot recompute on its own.
    public var rank: Int

    /// The rank of a list the server has not listed yet: after every one it has.
    public static let unranked = Int.max

    public init(
        id: String,
        list: TaskList?,
        role: MembershipRole?,
        position: String?,
        memberCount: Int,
        notify: [NotifyEvent],
        rank: Int
    ) {
        self.id = id
        self.list = list
        self.role = role
        self.position = position
        self.memberCount = memberCount
        self.notify = notify
        self.rank = rank
    }
}

public enum OutboxKind: String, Codable, Sendable {
    case task
    case list
    case claim
    case order
    case notify
}

/// The stored request. It is sent as it was stored and never rebuilt on retry.
public enum OutboxBody: Codable, Equatable, Sendable {
    case mutation(Mutation)
    case position(SetListPositionRequest)
    case notify(SetListNotifyRequest)
}

public struct OutboxRow: Codable, Equatable, Sendable {
    /// Generated once, when the person acted, and resent unchanged on every retry (F5.2).
    public var key: String
    /// Drain order: oldest first, one at a time (`SyncEngine.drain`).
    public var seq: Int
    public var kind: OutboxKind
    public var listId: String
    public var entityId: String
    /// Nil for a claim, which has no body.
    public var body: OutboxBody?
    /// Why the server refused it for good, or nil while it can still go.
    public var dead: String?

    public init(
        key: String,
        seq: Int,
        kind: OutboxKind,
        listId: String,
        entityId: String,
        body: OutboxBody?,
        dead: String?
    ) {
        self.key = key
        self.seq = seq
        self.kind = kind
        self.listId = listId
        self.entityId = entityId
        self.body = body
        self.dead = dead
    }
}

/// A row before the replica has given it its place in the queue.
public struct NewOutboxRow: Equatable, Sendable {
    public var key: String
    public var kind: OutboxKind
    public var listId: String
    public var entityId: String
    public var body: OutboxBody?

    public init(key: String, kind: OutboxKind, listId: String, entityId: String, body: OutboxBody?) {
        self.key = key
        self.kind = kind
        self.listId = listId
        self.entityId = entityId
        self.body = body
    }
}

public struct ListCursor: Codable, Equatable, Sendable {
    public var listId: String
    public var cursor: Int

    public init(listId: String, cursor: Int) {
        self.listId = listId
        self.cursor = cursor
    }
}

/// Everything the replica holds, as storage gives it back.
public struct ReplicaData: Codable, Equatable, Sendable {
    public var lists: [LocalList]
    public var tasks: [TaskItem]
    public var cursors: [ListCursor]
    public var outbox: [OutboxRow]
    /// What other people did that has not been seen yet (ADR 0012).
    public var activity: [ActivityLine]

    public init(
        lists: [LocalList] = [],
        tasks: [TaskItem] = [],
        cursors: [ListCursor] = [],
        outbox: [OutboxRow] = [],
        activity: [ActivityLine] = []
    ) {
        self.lists = lists
        self.tasks = tasks
        self.cursors = cursors
        self.outbox = outbox
        self.activity = activity
    }
}

/// One atomic write: everything a single `transact` block changed.
public struct WriteBatch: Codable, Equatable, Sendable {
    public var putLists: [LocalList] = []
    public var putTasks: [TaskItem] = []
    public var putCursors: [ListCursor] = []
    public var putOutbox: [OutboxRow] = []
    public var deleteOutbox: [String] = []
    /// Drop every activity line of these lists. Done before `putActivity`, so
    /// a list cleared and written to in one batch keeps what was written after.
    public var clearActivity: [String] = []
    /// Add each line, or replace the one with the same list, task and kind.
    public var putActivity: [ActivityLine] = []
    /// Drop the list, its tasks, its cursor and its activity.
    public var forgetLists: [String] = []

    public init() {}

    public var isEmpty: Bool {
        putLists.isEmpty && putTasks.isEmpty && putCursors.isEmpty && putOutbox.isEmpty
            && deleteOutbox.isEmpty && clearActivity.isEmpty && putActivity.isEmpty
            && forgetLists.isEmpty
    }
}

/// Where the replica survives the app being killed. One call is one atomic write.
@MainActor
public protocol Persistence: AnyObject {
    func write(_ batch: WriteBatch)
}

/// Stands in for storage that is not there.
public final class NoPersistence: Persistence {
    public init() {}
    public func write(_ batch: WriteBatch) {}
}

/// What `apply` did with a change: the same three answers as `ChangeApplier.kt`.
public enum ApplyOutcome: String, Sendable {
    /// Written, and the cursor advanced past it.
    case applied
    /// Already at or past this seq. Redelivery is a no-op, not an error (F5.2).
    case alreadyApplied = "already-applied"
    /// A seq beyond `cursor + 1`. Nothing written, cursor unmoved: pull the missing range (F5.6).
    case gap
}

@MainActor
public final class Replica {
    private var lists: [String: LocalList] = [:]
    private var tasks: [String: TaskItem] = [:]
    private var cursors: [String: Int] = [:]
    private var outbox: [String: OutboxRow] = [:]
    private var activity: [String: ActivityLine] = [:]
    private var nextSeq = 1
    private var batch: WriteBatch?
    private var closed = false
    private var listeners: [Int: @MainActor () -> Void] = [:]
    private var nextListener = 0
    private let persistence: any Persistence

    /// Changes on every write: what a screen compares to know it must read again.
    public private(set) var version = 0
    /// Set once the first `/auth/memberships` answer has landed this session.
    /// Before that, an empty replica means "not asked yet", not "no lists".
    public private(set) var hasMemberships = false

    /// Who is signed in here. Until it is set nothing is recorded as somebody
    /// else's doing: unknown is not "somebody else" (ADR 0012).
    public var accountUserId: String?
    /// Whether the app is on screen. A change that lands while it is, is
    /// already in front of the person, and is not recorded as news.
    public var isOnScreen = false

    public init(persistence: any Persistence = NoPersistence()) {
        self.persistence = persistence
    }

    /// Calls `listener` after every write. The returned closure stops it.
    public func subscribe(_ listener: @escaping @MainActor () -> Void) -> @MainActor () -> Void {
        let id = nextListener
        nextListener += 1
        listeners[id] = listener
        return { [weak self] in
            self?.listeners[id] = nil
        }
    }

    /// Replaces everything held in memory with what storage has.
    public func load(_ data: ReplicaData) {
        lists = Dictionary(data.lists.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        tasks = Dictionary(data.tasks.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        cursors = Dictionary(
            data.cursors.map { ($0.listId, $0.cursor) },
            uniquingKeysWith: { _, last in last }
        )
        outbox = Dictionary(data.outbox.map { ($0.key, $0) }, uniquingKeysWith: { _, last in last })
        activity = Dictionary(
            data.activity.map { ($0.key, $0) }, uniquingKeysWith: { _, last in last })
        nextSeq = (data.outbox.map(\.seq).max() ?? 0) + 1
        changed()
    }

    /// Signed out: nothing after this reaches storage, however late it lands.
    public func close() {
        closed = true
    }

    // MARK: - Reads

    public func list(_ id: String) -> LocalList? {
        lists[id]
    }

    public func allLists() -> [LocalList] {
        Array(lists.values)
    }

    public func task(_ id: String) -> TaskItem? {
        tasks[id]
    }

    /// Every task in the list, tombstones included. Callers filter.
    public func tasks(in listId: String) -> [TaskItem] {
        tasks.values.filter { $0.listId == listId }
    }

    public func cursor(_ listId: String) -> Int {
        cursors[listId] ?? 0
    }

    public func hasCursor(_ listId: String) -> Bool {
        cursors[listId] != nil
    }

    /// The oldest row still able to go, or nil when the outbox is drained.
    public func nextPending() -> OutboxRow? {
        outbox.values.filter { $0.dead == nil }.min { $0.seq < $1.seq }
    }

    public var pendingCount: Int {
        outbox.values.count { $0.dead == nil }
    }

    /// Edits the server refused for good. Surfaced so they are not silent.
    public var stuckCount: Int {
        outbox.values.count { $0.dead != nil }
    }

    /// A list made here that the server has not accepted as ours yet: nothing to pull or listen to.
    public func isUnclaimed(_ listId: String) -> Bool {
        outbox.values.contains { $0.kind == .claim && $0.listId == listId }
    }

    public func hasOutbox(for listId: String) -> Bool {
        outbox.values.contains { $0.listId == listId }
    }

    // MARK: - Writes

    /// Runs `body` as one atomic write. Reentrant: a block already inside one
    /// (the drain applying an ack and deleting its row) joins it rather than
    /// starting a second.
    @discardableResult
    public func transact<T>(_ body: () throws -> T) rethrows -> T {
        if batch != nil { return try body() }
        batch = WriteBatch()
        let result: T
        do {
            result = try body()
        } catch {
            flush()
            throw error
        }
        flush()
        changed()
        return result
    }

    /// A local edit: the entities and the outbox rows describing it, together (F5.7).
    public func commit(lists: [LocalList] = [], tasks: [TaskItem] = [], rows: [NewOutboxRow]) {
        transact {
            for list in lists { put(list) }
            for task in tasks { put(task) }
            for row in rows {
                put(
                    OutboxRow(
                        key: row.key,
                        seq: nextSeq,
                        kind: row.kind,
                        listId: row.listId,
                        entityId: row.entityId,
                        body: row.body,
                        dead: nil
                    )
                )
                nextSeq += 1
            }
        }
    }

    /// The single place a server change becomes local state. Socket push,
    /// `?since=` catch-up and mutation ack all come through here (F5.6), and
    /// the cursor only ever moves in the same write as the change (F5.8).
    ///
    /// `quietThrough` is the head of a list's first pull: every change up to
    /// it is history this device is only now catching up on, and is applied
    /// without being recorded as news (ADR 0012).
    @discardableResult
    public func apply(_ change: ChangeEnvelope, quietThrough: Int = 0) -> ApplyOutcome {
        transact {
            let current = cursor(change.listId)
            if change.seq <= current { return .alreadyApplied }
            if change.seq != current + 1 { return .gap }
            // In the same write as the change, so a change is recorded exactly
            // when it is applied: a crash before the commit replays both.
            if change.seq > quietThrough { record(change) }
            write(change)
            putCursor(change.listId, change.seq)
            return .applied
        }
    }

    /// A page of catch-up in one write rather than one per change.
    public func applyAll(_ changes: [ChangeEnvelope], quietThrough: Int = 0) {
        transact {
            for change in changes { apply(change, quietThrough: quietThrough) }
        }
    }

    // MARK: - What other people did (ADR 0012)

    /// The lines still recorded for a list, oldest first.
    public func activity(in listId: String) -> [ActivityLine] {
        activity.values.filter { $0.listId == listId }
            .sorted { ($0.seq, $0.key) < ($1.seq, $1.key) }
    }

    /// Lists with at least one line nobody has been shown yet, by id.
    public func listsWithNews() -> [String] {
        Set(activity.values.filter { !$0.posted }.map(\.listId)).sorted()
    }

    /// The list's lines are on screen in a notification: showing them again
    /// would not be news.
    public func markActivityPosted(_ listId: String) {
        transact {
            for var line in activity.values where line.listId == listId && !line.posted {
                line.posted = true
                putActivity(line)
            }
        }
    }

    /// The list was opened, or its notification dismissed: what it said has
    /// been seen, and the next change starts afresh.
    public func clearActivity(_ listId: String) {
        guard activity.values.contains(where: { $0.listId == listId }) else { return }
        transact {
            activity = activity.filter { $0.value.listId != listId }
            batch?.putActivity.removeAll { $0.listId == listId }
            batch?.clearActivity.append(listId)
        }
    }

    /// Records `change` if it is news to this account. Called before the
    /// change is written, so the task it reads is the task as it was.
    private func record(_ change: ChangeEnvelope) {
        if isOnScreen { return }
        guard
            let line = activityLine(
                for: change, before: tasks[change.entity.id], list: lists[change.listId],
                me: accountUserId)
        else { return }
        // Replaces the line for the same task and kind, unposted: it is news again.
        putActivity(line)
    }

    private func putActivity(_ line: ActivityLine) {
        precondition(batch != nil, "replica write outside transact()")
        activity[line.key] = line
        batch?.putActivity.removeAll { $0.key == line.key }
        batch?.putActivity.append(line)
    }

    /// The server acknowledged `key`: apply its echo and drop the row, together.
    @discardableResult
    public func completeRow(_ key: String, ack: ChangeEnvelope?) -> ApplyOutcome? {
        transact {
            let outcome = ack.map { apply($0) }
            deleteRow(key)
            return outcome
        }
    }

    /// Marked, never deleted: dropping something the person typed is worse than leaving it stuck.
    public func markDead(_ key: String, reason: String) {
        guard var row = outbox[key] else { return }
        row.dead = reason
        transact { put(row) }
    }

    /// Folds in an `/auth/memberships` answer. New lists appear unnamed until
    /// their changelog is pulled; a list this account is no longer on is
    /// forgotten (#60), unless it still has something in the outbox: a list
    /// made offline is correctly absent from the answer until its claim lands,
    /// and forgetting it would throw away what somebody just typed.
    public func noteMemberships(_ memberships: [Membership]) {
        transact {
            for (rank, membership) in memberships.enumerated() {
                let known = lists[membership.listId]
                // A drag queued after the drain started is newer than whatever
                // this answer says. Keep it until its own row lands. The same
                // goes for a notification choice made here.
                let dragPending = hasPending(.order, for: membership.listId)
                let notifyPending = hasPending(.notify, for: membership.listId)
                put(
                    LocalList(
                        id: membership.listId,
                        list: known?.list,
                        role: membership.role,
                        position: dragPending ? known?.position : membership.position,
                        memberCount: membership.memberCount,
                        notify: notifyPending ? (known?.notify ?? []) : membership.notify,
                        rank: rank
                    )
                )
            }
            let mine = Set(memberships.map(\.listId))
            for id in Array(lists.keys) where !mine.contains(id) && !hasOutbox(for: id) {
                forget(id)
            }
        }
        hasMemberships = true
        changed()
    }

    // MARK: - Internals

    private func hasPending(_ kind: OutboxKind, for listId: String) -> Bool {
        outbox.values.contains { $0.kind == kind && $0.listId == listId && $0.dead == nil }
    }

    /// The envelope is the whole entity as the server resolved it, so there is
    /// no merge to do: F5.4 happened on the server. One exception, the same as
    /// `ChangeApplier.kt`: if this device still has another edit to the same
    /// entity queued, this change is an echo of a tap the person already moved
    /// past. Writing it would flash the old value until the last echo lands,
    /// so the write (not the cursor advance) is skipped; the last echo has
    /// nothing left to shadow it and leaves the server's value behind.
    private func write(_ change: ChangeEnvelope) {
        let entityId = change.entity.id
        let shadowed = outbox.values.contains { row in
            row.entityId == entityId
                && row.key != change.idempotencyKey
                && row.dead == nil
                && (row.kind == .task || row.kind == .list)
        }
        if shadowed { return }

        switch change.entity {
        case .task(let task):
            put(task)
        case .list(let list):
            // Role, order and member count come from /auth/memberships, not
            // the changelog. Keep whatever is already known (#68).
            let known = lists[entityId]
            put(
                LocalList(
                    id: entityId,
                    list: list,
                    role: known?.role,
                    position: known?.position,
                    memberCount: known?.memberCount ?? 1,
                    notify: known?.notify ?? [],
                    rank: known?.rank ?? LocalList.unranked
                )
            )
        }
    }

    private func flush() {
        let finished = batch ?? WriteBatch()
        batch = nil
        if !finished.isEmpty && !closed {
            persistence.write(finished)
        }
    }

    private func put(_ list: LocalList) {
        precondition(batch != nil, "replica write outside transact()")
        lists[list.id] = list
        batch?.putLists.append(list)
    }

    private func put(_ task: TaskItem) {
        precondition(batch != nil, "replica write outside transact()")
        tasks[task.id] = task
        batch?.putTasks.append(task)
    }

    private func putCursor(_ listId: String, _ cursor: Int) {
        precondition(batch != nil, "replica write outside transact()")
        cursors[listId] = cursor
        batch?.putCursors.append(ListCursor(listId: listId, cursor: cursor))
    }

    private func put(_ row: OutboxRow) {
        precondition(batch != nil, "replica write outside transact()")
        outbox[row.key] = row
        batch?.putOutbox.append(row)
    }

    private func deleteRow(_ key: String) {
        precondition(batch != nil, "replica write outside transact()")
        outbox[key] = nil
        batch?.deleteOutbox.append(key)
    }

    private func forget(_ listId: String) {
        precondition(batch != nil, "replica write outside transact()")
        lists[listId] = nil
        cursors[listId] = nil
        tasks = tasks.filter { $0.value.listId != listId }
        activity = activity.filter { $0.value.listId != listId }
        batch?.forgetLists.append(listId)
    }

    private func changed() {
        version += 1
        for listener in Array(listeners.values) { listener() }
    }
}
