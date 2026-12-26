// What somebody else did on a shared list, kept until it has been shown: the
// content of that list's notification (ADR 0012). The Swift reading of
// `TaskActivity.kt` and `ListActivityRecorder.kt`.
//
// A line is composed on the phone, from the change and what the replica
// already holds, never from the push that started the sync (M1). That is also
// why it is recorded for every change however it arrived: by catch-up, by a
// drain's echo, or over a socket.

/// The facts about a task that decide which kind of change it was.
public struct TaskFacts: Equatable, Sendable {
    public var title: String
    public var done: Bool
    public var starred: Bool
    public var deleted: Bool

    public init(title: String, done: Bool, starred: Bool, deleted: Bool) {
        self.title = title
        self.done = done
        self.starred = starred
        self.deleted = deleted
    }

    public init(_ task: TaskItem) {
        self.init(
            title: task.title, done: task.done, starred: task.starred,
            deleted: task.deletedAt != nil)
    }
}

/// Compares a task as this phone last had it (`before`, nil if it never had
/// it) with the same task as a change leaves it, and names the change.
///
/// One change can touch several fields; it is named once, by the one that
/// matters most to somebody glancing at a lock screen: gone, then ticked, then
/// anything else. Nil means nothing worth a notification: a move (position
/// only), a change to a task already deleted here (tombstones are sticky,
/// F5.3, so there is nothing left to tell), or a task created and deleted
/// before this phone ever saw it.
public func classifyTaskChange(before: TaskFacts?, after: TaskFacts) -> NotifyEvent? {
    guard let before else { return after.deleted ? nil : .added }
    if before.deleted { return nil }
    if after.deleted { return .deleted }
    if before.done != after.done { return .checked }
    if before.title != after.title || before.starred != after.starred { return .updated }
    return nil
}

/// One line of a list's notification, waiting to be shown.
///
/// There is one per (list, task, kind): a task renamed three times while the
/// phone slept is one "changed" line carrying the latest title, not three.
public struct ActivityLine: Codable, Equatable, Sendable {
    public var listId: String
    public var taskId: String
    public var kind: NotifyEvent
    /// The task's title as of this change: what the line says if the task is gone.
    public var title: String
    public var authorUserId: String
    /// The change's seq: orders the lines, newest last.
    public var seq: Int
    /// Already shown in a notification, so showing it again would not be news.
    public var posted: Bool

    public init(
        listId: String,
        taskId: String,
        kind: NotifyEvent,
        title: String,
        authorUserId: String,
        seq: Int,
        posted: Bool = false
    ) {
        self.listId = listId
        self.taskId = taskId
        self.kind = kind
        self.title = title
        self.authorUserId = authorUserId
        self.seq = seq
        self.posted = posted
    }

    /// What makes two lines the same line.
    public var key: String {
        "\(listId)\n\(taskId)\n\(kind.rawValue)"
    }
}

/// Decides whether an applied change is something this account asked to hear
/// about, and if so returns the line its notification will show.
///
/// Nothing is recorded:
/// - for this account's own edits, on any device;
/// - for a change with no author (older than the field), or before this
///   device knows who it is signed in as: unknown is not "somebody else";
/// - on a list that is not shared, or not subscribed to that kind of change;
/// - for a change to the list itself, or one `classifyTaskChange` has no name for.
///
/// The two remaining reasons belong to the caller, which knows them: the app
/// is on screen, and a list's first pull, whose whole history is not news.
public func activityLine(
    for change: ChangeEnvelope,
    before: TaskItem?,
    list: LocalList?,
    me: String?
) -> ActivityLine? {
    guard case .task(let task) = change.entity else { return nil }
    guard let author = change.authorUserId, let me, author != me else { return nil }
    guard let list, list.memberCount > 1 else { return nil }
    guard let kind = classifyTaskChange(before: before.map(TaskFacts.init), after: TaskFacts(task))
    else { return nil }
    guard list.notify.contains(kind) else { return nil }
    return ActivityLine(
        listId: change.listId, taskId: task.id, kind: kind, title: task.title,
        authorUserId: author, seq: change.seq)
}
