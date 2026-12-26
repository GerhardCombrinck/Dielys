// Turns the lines the replica recorded into one notification per list
// (ADR 0012): composed here, from the replica, after the sync, and never from
// a push (M1). The Swift reading of Android's `ListNotifier.kt`.
//
// One notification per list, rewritten in place: the third change on
// "Groceries" updates that list's notification and does not stack a third one
// under it. A list is only posted again when it has a line nobody has seen
// yet, so a sync that brought nothing new does not buzz again.
//
// What actually puts it on the screen is behind `NotificationPoster`, so
// everything above that line runs in a test with no phone.
import DielysCore
import DielysDesign

/// What the phone is asked to show for one list.
public struct ListNotification: Equatable, Sendable {
    public var listId: String
    /// The list's name.
    public var title: String
    /// One line per change, newest first.
    public var body: String
    /// How many changes it stands for.
    public var count: Int

    public init(listId: String, title: String, body: String, count: Int) {
        self.listId = listId
        self.title = title
        self.body = body
        self.count = count
    }
}

/// The phone's notification centre, as far as this app uses it.
@MainActor
public protocol NotificationPoster: AnyObject {
    /// Whether the person has allowed this app to show notifications.
    func isAllowed() async -> Bool
    /// Shows it, replacing the one already shown for the same list.
    func post(_ notification: ListNotification) async
    /// Takes the list's notification off the screen.
    func cancel(listId: String)
}

/// Who is on a list: the only names this system has for anybody.
public protocol MemberDirectory: Sendable {
    func members(of listId: String) async throws -> [ListMember]
}

extension APIClient: MemberDirectory {}

@MainActor
public final class ListNotifier {
    /// About as many as fit on a lock screen before the system cuts them off.
    /// The same number Android shows.
    public static let maxLines = 6

    private let replica: Replica
    private let poster: any NotificationPoster
    private let directory: any MemberDirectory
    private let words: @MainActor () -> Words
    /// Who a user id is, as shown in a line. In memory only: a list's members
    /// are asked again after the app starts, which is cheap and never stale
    /// for longer than that.
    private var names: [String: String] = [:]
    private var inFlight: Task<Void, Never>?

    public init(
        replica: Replica,
        poster: any NotificationPoster,
        directory: any MemberDirectory,
        words: @escaping @MainActor () -> Words
    ) {
        self.replica = replica
        self.poster = poster
        self.directory = directory
        self.words = words
    }

    /// Posts every list with news. Called at the end of each sync run. Two
    /// calls never run at once: the second waits, and finds nothing left.
    public func postPending() async {
        let previous = inFlight
        let task = Task { [weak self] in
            await previous?.value
            await self?.postAll()
        }
        inFlight = task
        await task.value
    }

    /// The list was opened, or its notification swiped away: what it said has
    /// been seen, so it goes, and the next change starts a fresh one.
    public func forget(_ listId: String) {
        replica.clearActivity(listId)
        poster.cancel(listId: listId)
    }

    private func postAll() async {
        for listId in replica.listsWithNews() { await postList(listId) }
    }

    private func postList(_ listId: String) async {
        guard let pending = subscribedLines(listId) else {
            // Unsubscribed, unshared or gone since it was recorded.
            forget(listId)
            return
        }
        if !(await poster.isAllowed()) {
            // Nothing recorded now could ever be shown; keeping it would only
            // make the first notification after permission is granted a wall
            // of old news.
            replica.clearActivity(listId)
            return
        }
        await learnNames(listId, pending.lines.map(\.authorUserId))

        // Read again: a change may have landed while the two questions above
        // were out. From here to `markActivityPosted` nothing else runs, so
        // what is marked as shown is exactly what is in the notification.
        guard let current = subscribedLines(listId) else {
            forget(listId)
            return
        }
        let notification = Self.compose(
            list: current.list,
            lines: current.lines,
            task: { [replica] in replica.task($0) },
            names: names,
            words: words()
        )
        replica.markActivityPosted(listId)
        await poster.post(notification)
    }

    /// What is still recorded for the list, in the kinds it is still
    /// subscribed to. Nil when there is nothing to say or nobody to say it to.
    private func subscribedLines(_ listId: String) -> (list: LocalList, lines: [ActivityLine])? {
        guard let list = replica.list(listId), list.memberCount > 1, list.list?.deletedAt == nil
        else { return nil }
        let lines = replica.activity(in: listId).filter { list.notify.contains($0.kind) }
        return lines.isEmpty ? nil : (list, lines)
    }

    /// Names people by the part of their email before the `@`, the only name
    /// this system has for anybody. The list's members are asked for once,
    /// and only when somebody in `authors` is not known yet. If that fails,
    /// or they have since left, the line says "Someone" and the notification
    /// still appears.
    private func learnNames(_ listId: String, _ authors: [String]) async {
        if authors.allSatisfy({ names[$0] != nil }) { return }
        guard let members = try? await directory.members(of: listId) else {
            // Offline between the sync and here, or no longer on the list.
            return
        }
        for member in members {
            names[member.userId] = Self.shortName(member.email)
        }
    }

    static func shortName(_ email: String) -> String {
        String(email.prefix { $0 != "@" })
    }

    /// The whole notification for one list.
    static func compose(
        list: LocalList,
        lines: [ActivityLine],
        task: (String) -> TaskItem?,
        names: [String: String],
        words: Words
    ) -> ListNotification {
        let texts = lines.map { line in
            Self.line(line, task: task(line.taskId), who: names[line.authorUserId] ?? words.notifySomeone, words: words)
        }
        let name = list.list?.title ?? ""
        let title = name.allSatisfy(\.isWhitespace) ? words.untitledList : name

        // Newest first, as a glance wants them.
        var shown = Array(texts.reversed().prefix(maxLines))
        if texts.count > maxLines {
            shown.append(words.notifyMore(n: texts.count - maxLines))
        }
        return ListNotification(
            listId: list.id, title: title, body: shown.joined(separator: "\n"), count: texts.count)
    }

    /// One line. Read against the task as it is now, where there still is
    /// one: a task ticked and unticked again says "unticked", and a renamed
    /// one says its current name.
    private static func line(_ line: ActivityLine, task: TaskItem?, who: String, words: Words) -> String {
        let item = task?.title ?? line.title
        switch line.kind {
        case .added: return words.notifyLineAdded(who: who, item: item)
        case .checked:
            return task?.done == false
                ? words.notifyLineUnchecked(who: who, item: item)
                : words.notifyLineChecked(who: who, item: item)
        case .deleted: return words.notifyLineDeleted(who: who, item: item)
        case .updated: return words.notifyLineUpdated(who: who, item: item)
        }
    }
}
