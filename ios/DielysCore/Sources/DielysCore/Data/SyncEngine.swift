// Drains the outbox, then pulls whatever the server has that this device does
// not. The Swift port of the web client's `data/syncEngine.ts`, which follows
// Android's `SyncEngine.kt`.
//
// It talks to `SyncAPI`, not to the network, so the offline scenarios are plain
// tests against a fake that throws (H1).
//
// What is not here yet: deciding *when* to run. The web client has `request()`,
// which folds a burst of taps into one run and retries with backoff; Android
// has WorkManager. The iPhone's version depends on the app's life cycle and
// its background tasks, and comes with the app.

/// The calls sync needs. The app's implementation makes them over HTTP.
public protocol SyncAPI: Sendable {
    func memberships() async throws -> [Membership]
    func changes(listId: String, since: Int) async throws -> CatchUpResponse
    func mutate(listId: String, mutation: Mutation) async throws -> MutationAck
    func claim(listId: String) async throws
    func setListPosition(_ request: SetListPositionRequest) async throws
    func setListNotify(_ request: SetListNotifyRequest) async throws
}

/// The server answered, and the answer was a refusal.
public struct APIError: Error, Equatable, Sendable {
    public let status: Int
    public let code: String

    public init(status: Int, code: String) {
        self.status = status
        self.code = code
    }
}

public enum SyncOutcome: String, Sendable {
    case success
    case retry
    case sessionExpired = "session-expired"
}

/// How a failed call should be treated.
public enum SyncFailure: Sendable {
    case rejected
    case retry
    case sessionExpired

    /// A 4xx is the server refusing this request for good, and no retry can fix
    /// it. The exceptions are 401 (the refresh already failed: the session is
    /// over), and 408 and 429 (try later). Anything else, including a call that
    /// never got an answer, is worth retrying.
    public static func classify(_ error: any Error) -> SyncFailure {
        guard let error = error as? APIError else { return .retry }
        if error.status == 401 { return .sessionExpired }
        if error.status == 408 || error.status == 429 { return .retry }
        if error.status >= 400 && error.status < 500 { return .rejected }
        return .retry
    }

    var outcome: SyncOutcome {
        switch self {
        case .rejected, .retry: .retry
        case .sessionExpired: .sessionExpired
        }
    }
}

@MainActor
public final class SyncEngine {
    private static let catchUpParallel = 6

    private let replica: Replica
    private let api: any SyncAPI
    private var stopped = false
    /// The first sync after start ignores the memberships' heads and pulls
    /// every list, which bounds how long a lost head report can leave one behind.
    private var sweepDone = false
    /// Lists whose changelog has answered since this engine started. A list
    /// the server has no head for (`maxSeq` nil) has to be asked, but once, not
    /// on every sync: after it has answered, a head that is still nil means no
    /// write has been recorded since, the same as a head that equals the
    /// cursor (ADR 0017).
    private var asked: Set<String> = []
    /// One pull per list at a time: a socket's hello, opening the list and a
    /// full sync can all ask for the same one at once.
    private var pulling: [String: Task<SyncOutcome, Never>] = [:]

    public init(replica: Replica, api: any SyncAPI) {
        self.replica = replica
        self.api = api
    }

    /// Signed out, or the app is going away: nothing more is sent or applied.
    public func stop() {
        stopped = true
    }

    /// Sends what is queued, then pulls what is new.
    public func sync() async -> SyncOutcome {
        let drained = await drain()
        if drained != .success { return drained }

        let memberships: [Membership]
        do {
            memberships = try await api.memberships()
        } catch {
            return SyncFailure.classify(error).outcome
        }
        replica.noteMemberships(memberships)

        var heads: [String: Int] = [:]
        for membership in memberships {
            if let head = membership.maxSeq { heads[membership.listId] = head }
        }
        let sweep = !sweepDone
        let due = replica.allLists()
            .filter { sweep || !isCaughtUp($0.id, head: heads[$0.id]) }
            .map(\.id)
        let outcome = await catchUpAll(due)
        if outcome != .success { return outcome }
        sweepDone = true
        return .success
    }

    /// Sends pending rows oldest first, one at a time: two edits to the same
    /// entity must reach the server in the order they were made, because it
    /// resolves conflicts by the timestamp it stamps on arrival (F5.4). A row
    /// is dropped only once acknowledged, in the same write that applies its
    /// echo; an app killed in between resends it with the same key, and the
    /// server answers with the original result (F5.2).
    public func drain() async -> SyncOutcome {
        var gapped: [String] = []
        while true {
            if stopped { return .success }
            guard let row = replica.nextPending() else { break }
            switch await send(row) {
            case .done:
                continue
            case .gap:
                if !gapped.contains(row.listId) { gapped.append(row.listId) }
            case .stopped(let outcome):
                return outcome
            }
        }
        for listId in gapped {
            let outcome = await catchUp(listId)
            if outcome != .success { return outcome }
        }
        return .success
    }

    /// `GET ?since=cursor`, applied through the same `Replica.apply` a socket
    /// uses (F5.6), paging until the server stops truncating. A list the
    /// server refuses (403: no longer ours) is left for the memberships answer
    /// to forget, not retried.
    public func catchUp(_ listId: String) async -> SyncOutcome {
        if let existing = pulling[listId] { return await existing.value }
        let pull = Task { await self.pull(listId) }
        pulling[listId] = pull
        let outcome = await pull.value
        pulling[listId] = nil
        return outcome
    }

    /// A change pushed over a socket. A gap pulls the missing range over HTTP.
    public func receive(_ change: ChangeEnvelope) async {
        if replica.apply(change) == .gap { _ = await catchUp(change.listId) }
    }

    /// A hint from the account socket (ADR 0017): something moved, go and
    /// look. It carries no content, so nothing is applied from it. A named
    /// list that is past this device's cursor is pulled over HTTP like any
    /// other catch-up (F5.6), and anything else (a list never heard of, a
    /// membership change, a kind of signal this build does not know) is
    /// answered with a full sync, which is always a correct response to a hint.
    public func signal(_ hint: AccountSignal) async -> SyncOutcome {
        if case .listChanged(let listId, let seq) = hint, replica.list(listId) != nil {
            // Already here: this device made the change, or its list socket had it.
            if seq <= replica.cursor(listId) { return .success }
            return await catchUp(listId)
        }
        return await sync()
    }

    // MARK: - Internals

    private enum SendResult {
        case done
        case gap
        case stopped(SyncOutcome)
    }

    private func isCaughtUp(_ listId: String, head: Int?) -> Bool {
        guard let head else { return asked.contains(listId) }
        // An empty changelog leaves no cursor behind, so having asked counts too.
        let known = replica.hasCursor(listId) || asked.contains(listId)
        return known && replica.cursor(listId) >= head
    }

    /// Pulls several lists a few at a time. One after another, a first sign-in
    /// with many lists paid a full round trip per list before the last one
    /// appeared. Each pull still commits its own pages, so lists show up as
    /// they land; the first failure stops handing out more and is what gets
    /// returned.
    private func catchUpAll(_ listIds: [String]) async -> SyncOutcome {
        let queue = PullQueue(listIds)
        // Plain tasks, which stay on the main actor like the rest of this class.
        let workers = (0..<min(Self.catchUpParallel, listIds.count)).map { _ in
            Task {
                while queue.failure == .success, let listId = queue.next() {
                    let outcome = await self.catchUp(listId)
                    if outcome != .success && queue.failure == .success {
                        queue.failure = outcome
                    }
                }
            }
        }
        for worker in workers { await worker.value }
        return queue.failure
    }

    private func pull(_ listId: String) async -> SyncOutcome {
        while true {
            if stopped { return .success }
            let page: CatchUpResponse
            do {
                page = try await api.changes(listId: listId, since: replica.cursor(listId))
            } catch {
                switch SyncFailure.classify(error) {
                case .rejected: return .success
                case .retry: return .retry
                case .sessionExpired: return .sessionExpired
                }
            }
            if stopped { return .success }
            replica.applyAll(page.changes)
            // An empty page that still claims more would loop forever.
            if !page.truncated || page.changes.isEmpty {
                asked.insert(listId)
                return .success
            }
        }
    }

    private func send(_ row: OutboxRow) async -> SendResult {
        do {
            switch (row.kind, row.body) {
            case (.claim, _):
                try await api.claim(listId: row.listId)
                if !stopped { replica.completeRow(row.key, ack: nil) }
                return .done
            case (.order, .position(let request)):
                // Lands on this account's membership row: no changelog, no echo.
                try await api.setListPosition(request)
                if !stopped { replica.completeRow(row.key, ack: nil) }
                return .done
            case (.notify, .notify(let request)):
                // The same shape as a drag: this account's membership row (ADR 0012).
                try await api.setListNotify(request)
                if !stopped { replica.completeRow(row.key, ack: nil) }
                return .done
            case (.task, .mutation(let mutation)), (.list, .mutation(let mutation)):
                let ack = try await api.mutate(listId: row.listId, mutation: mutation)
                if stopped { return .stopped(.success) }
                return replica.completeRow(row.key, ack: ack.change) == .gap ? .gap : .done
            default:
                // A row whose body is not the one its kind sends can never go.
                // It is kept and marked, like any other edit that cannot land.
                replica.markDead(row.key, reason: "local malformed-row")
                return .done
            }
        } catch {
            switch SyncFailure.classify(error) {
            case .retry:
                return .stopped(.retry)
            case .sessionExpired:
                return .stopped(.sessionExpired)
            case .rejected:
                let reason = (error as? APIError).map { "\($0.status) \($0.code)" } ?? "rejected"
                replica.markDead(row.key, reason: reason)
                return .done
            }
        }
    }
}

/// What the workers of one `catchUpAll` share: the lists still to pull, and
/// the first failure.
@MainActor
private final class PullQueue {
    private let listIds: [String]
    private var index = 0
    var failure = SyncOutcome.success

    init(_ listIds: [String]) {
        self.listIds = listIds
    }

    func next() -> String? {
        guard index < listIds.count else { return nil }
        defer { index += 1 }
        return listIds[index]
    }
}
