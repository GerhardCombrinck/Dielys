// Every action a person takes, as a local write. The Swift port of the web
// client's `data/repository.ts`, which follows Android's `DielysRepository.kt`.
// Each one updates the replica and queues the outbox row describing the same
// change in one `commit` (F5.7), then asks for a drain. Nothing here waits on
// the network: the screen shows the edit in the same frame the tap happened in.
//
// Positions follow the same rules the other clients' do (F5.5); see Android's
// repository for why a star or a tick also moves the task. An action that has
// to find a position can throw `PositionError`, which only happens when the
// neighbours it was given are out of order.

@MainActor
public final class Repository {
    private let replica: Replica
    private let deviceId: String
    /// Called after every commit. The app points it at "send what is queued".
    private let onCommit: @MainActor () -> Void
    /// Milliseconds since 1970.
    private let now: @MainActor () -> Int64

    public init(
        replica: Replica,
        deviceId: String,
        onCommit: @escaping @MainActor () -> Void,
        now: @escaping @MainActor () -> Int64
    ) {
        self.replica = replica
        self.deviceId = deviceId
        self.onCommit = onCommit
        self.now = now
    }

    // MARK: - Lists

    /// List ids are client-generated (F5.1): claim, then name. Both are queued,
    /// so this works offline too. Returns the new id, or "" for an empty title.
    @discardableResult
    public func createList(title: String) -> String {
        let trimmed = trim(title)
        if trimmed.isEmpty { return "" }
        let id = newId()
        let list = TaskList(
            id: id,
            title: trimmed,
            backgroundPhotoUrl: nil,
            archived: false,
            deletedAt: nil,
            updatedAt: iso()
        )
        let local = LocalList(
            id: id,
            list: list,
            role: .owner,
            position: nil,
            memberCount: 1,
            notify: [],
            rank: LocalList.unranked
        )
        replica.commit(
            lists: [local],
            rows: [
                NewOutboxRow(key: newId(), kind: .claim, listId: id, entityId: id, body: nil),
                listRow(id, ListPatch(title: trimmed)),
            ]
        )
        onCommit()
        return id
    }

    public func renameList(_ listId: String, title: String) {
        let trimmed = trim(title)
        if trimmed.isEmpty { return }
        commitList(listId, ListPatch(title: trimmed)) { $0.title = trimmed }
    }

    /// Out of the way for everybody on it, owner-only (ADR 0014).
    public func archiveList(_ listId: String) {
        commitList(listId, ListPatch(archived: true)) { $0.archived = true }
    }

    /// Back among the lists and, with `untick`, with everything ticked off last
    /// time ticked back on, ready to use again (ADR 0014). One commit for the
    /// restore and every untick, each the same patch a tap would send.
    public func restoreList(_ listId: String, untick: Bool) {
        guard var known = replica.list(listId), var list = known.list else { return }
        list.archived = false
        known.list = list
        let unticked = (untick ? Ordering.done(replica.tasks(in: listId)) : []).map { task in
            var copy = task
            copy.done = false
            return copy
        }
        replica.commit(
            lists: [known],
            tasks: unticked,
            rows: [listRow(listId, ListPatch(archived: false))]
                + unticked.map { taskRow($0, TaskPatch(done: false)) }
        )
        onCommit()
    }

    public func deleteList(_ listId: String) {
        let deletedAt = iso()
        commitList(listId, ListPatch(deletedAt: deletedAt)) { $0.deletedAt = deletedAt }
    }

    // MARK: - Tasks

    /// Returns the new id, or "" for an empty title.
    @discardableResult
    public func addTask(to listId: String, title: String, atTop: Bool) throws -> String {
        let trimmed = trim(title)
        if trimmed.isEmpty { return "" }
        let position = try newTaskPosition(in: listId, atTop: atTop)
        let task = TaskItem(
            id: newId(),
            listId: listId,
            title: trimmed,
            done: false,
            starred: false,
            position: position,
            deletedAt: nil,
            updatedAt: iso()
        )
        // A create MUST carry title and position: the server invents neither.
        commitTask(task, TaskPatch(title: trimmed, position: position))
        return task.id
    }

    public func setDone(_ taskId: String, done: Bool) throws {
        guard var task = replica.task(taskId) else { return }
        if !done {
            task.done = false
            commitTask(task, TaskPatch(done: false))
            return
        }
        let firstDone = Ordering.done(replica.tasks(in: task.listId)).first
        if let firstDone, firstDone.id != task.id {
            task.position = try Position.between(nil, firstDone.position)
        }
        task.done = true
        commitTask(task, TaskPatch(done: true, position: task.position))
    }

    public func setStarred(_ taskId: String, starred: Bool) throws {
        guard var task = replica.task(taskId) else { return }
        if !starred {
            task.starred = false
            commitTask(task, TaskPatch(starred: false))
            return
        }
        let first = Ordering.active(replica.tasks(in: task.listId)).first
        if let first, first.id != task.id {
            task.position = try Position.between(nil, first.position)
        }
        task.starred = true
        commitTask(task, TaskPatch(starred: true, position: task.position))
    }

    public func renameTask(_ taskId: String, title: String) {
        let trimmed = trim(title)
        guard var task = replica.task(taskId), !trimmed.isEmpty, trimmed != task.title else { return }
        task.title = trimmed
        commitTask(task, TaskPatch(title: trimmed))
    }

    /// A tombstone, never a delete (F5.3).
    public func deleteTask(_ taskId: String) {
        guard var task = replica.task(taskId) else { return }
        let deletedAt = iso()
        task.deletedAt = deletedAt
        commitTask(task, TaskPatch(deletedAt: deletedAt))
    }

    /// Onto another list, as a new task there and a tombstone here, in one
    /// commit (ADR 0015). A fresh id, because the old one is tombstoned for
    /// good (F5.3); title and star come along, and a starred one goes to the
    /// very top. Returns the new id, or "" when there was nothing to move.
    @discardableResult
    public func moveTask(_ taskId: String, toList targetListId: String, atTop: Bool) throws -> String {
        guard let task = replica.task(taskId), task.deletedAt == nil, task.listId != targetListId
        else { return "" }
        let position: String
        if task.starred {
            let first = Ordering.active(replica.tasks(in: targetListId)).first
            position = try Position.between(nil, first?.position)
        } else {
            position = try newTaskPosition(in: targetListId, atTop: atTop)
        }
        let copy = TaskItem(
            id: newId(),
            listId: targetListId,
            title: task.title,
            done: false,
            starred: task.starred,
            position: position,
            deletedAt: nil,
            updatedAt: iso()
        )
        let deletedAt = iso()
        var gone = task
        gone.deletedAt = deletedAt
        replica.commit(
            tasks: [copy, gone],
            rows: [
                // A create MUST carry title and position; the star rides along with it.
                taskRow(
                    copy,
                    TaskPatch(title: copy.title, starred: copy.starred ? true : nil, position: position)
                ),
                taskRow(gone, TaskPatch(deletedAt: deletedAt)),
            ]
        )
        onCommit()
        return copy.id
    }

    /// One row written, siblings never renumbered (F5.5, H3.9).
    public func moveTask(_ taskId: String, after afterId: String?, before beforeId: String?) throws {
        guard var task = replica.task(taskId) else { return }
        let after = afterId.flatMap { replica.task($0) }
        let before = beforeId.flatMap { replica.task($0) }
        let position = try Position.between(after?.position, before?.position)
        task.position = position
        commitTask(task, TaskPatch(position: position))
    }

    /// This account's own order, not a list mutation (PROTOCOL.md "Ordering the
    /// lists"). The first drag seeds every keyless list in the order it is
    /// already shown.
    public func moveList(_ listId: String, after afterId: String?, before beforeId: String?) throws {
        let ordered = Ordering.sorted(replica.allLists())
        guard ordered.contains(where: { $0.id == listId }) else { return }

        let seeded = try Ordering.seedPositions(ordered)
        let byId = Dictionary(seeded.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        guard var moved = byId[listId] else { return }
        let after = afterId.flatMap { byId[$0] }
        let before = beforeId.flatMap { byId[$0] }
        moved.position = try Position.between(after?.position, before?.position)

        let unseeded = Set(ordered.filter { $0.position == nil }.map(\.id))
        let writes = seeded.filter { unseeded.contains($0.id) && $0.id != listId } + [moved]

        replica.commit(
            lists: writes,
            rows: writes.map { list in
                let body = SetListPositionRequest(listId: list.id, position: list.position ?? "")
                return NewOutboxRow(
                    key: newId(),
                    kind: .order,
                    listId: list.id,
                    entityId: list.id,
                    body: .position(body)
                )
            }
        )
        onCommit()
    }

    /// Which changes on this list this account wants a notification for
    /// (ADR 0012): the whole set; empty turns it off. This account's own
    /// membership row, queued like a drag, never a list mutation. The row's
    /// entity id is not the list's, so it never shadows the list's own changes.
    public func setNotify(_ listId: String, events: [NotifyEvent]) {
        guard var known = replica.list(listId) else { return }
        let chosen = NotifyEvent.allCases.filter { events.contains($0) }
        known.notify = chosen
        replica.commit(
            lists: [known],
            rows: [
                NewOutboxRow(
                    key: newId(),
                    kind: .notify,
                    listId: listId,
                    entityId: "notify:\(listId)",
                    body: .notify(SetListNotifyRequest(listId: listId, events: chosen))
                )
            ]
        )
        onCommit()
    }

    // MARK: - Internals

    /// Where `addTask` puts a new task: under the starred rows, or at the bottom (#62).
    private func newTaskPosition(in listId: String, atTop: Bool) throws -> String {
        let active = Ordering.active(replica.tasks(in: listId))
        if !atTop { return try Position.between(active.last?.position, nil) }
        let spot = Ordering.spotUnderStarred(active)
        let above = spot > 0 ? active[spot - 1].position : nil
        let below = spot < active.count ? active[spot].position : nil
        return try Position.between(above, below)
    }

    private func commitTask(_ task: TaskItem, _ patch: TaskPatch) {
        replica.commit(tasks: [task], rows: [taskRow(task, patch)])
        onCommit()
    }

    private func taskRow(_ task: TaskItem, _ patch: TaskPatch) -> NewOutboxRow {
        let mutation = Mutation(
            listId: task.listId,
            idempotencyKey: newId(),
            deviceId: deviceId,
            entityId: task.id,
            patch: .task(patch)
        )
        return NewOutboxRow(
            key: mutation.idempotencyKey,
            kind: .task,
            listId: task.listId,
            entityId: task.id,
            body: .mutation(mutation)
        )
    }

    private func commitList(_ listId: String, _ patch: ListPatch, change: (inout TaskList) -> Void) {
        guard var known = replica.list(listId), var list = known.list else { return }
        change(&list)
        known.list = list
        replica.commit(lists: [known], rows: [listRow(listId, patch)])
        onCommit()
    }

    private func listRow(_ listId: String, _ patch: ListPatch) -> NewOutboxRow {
        let mutation = Mutation(
            listId: listId,
            idempotencyKey: newId(),
            deviceId: deviceId,
            entityId: listId,
            patch: .list(patch)
        )
        return NewOutboxRow(
            key: mutation.idempotencyKey,
            kind: .list,
            listId: listId,
            entityId: listId,
            body: .mutation(mutation)
        )
    }

    private func newId() -> String {
        UUID7.make(now: now())
    }

    private func iso() -> String {
        Timestamp.iso8601(milliseconds: now())
    }

    /// What JavaScript's `trim` and Kotlin's `trim` take off: whitespace at either end.
    private func trim(_ text: String) -> String {
        let scalars = text.unicodeScalars
        guard let first = scalars.firstIndex(where: { !$0.properties.isWhitespace }),
            let last = scalars.lastIndex(where: { !$0.properties.isWhitespace })
        else { return "" }
        return String(scalars[first...last])
    }
}
