// One signed-in account on this phone: its stored replica, the engine that
// syncs it, the repository the screens write through, the socket that says
// when to look, the timer underneath that, and its notifications. The Swift
// counterpart of the web client's `store.tsx`.
//
// Nothing here is a screen and nothing here names an Apple framework. The
// app tells it three things — it came to the front, it left the front, it was
// woken in the background — and what it needs from the phone (a socket, a
// clock, the notification centre) is handed in, so all of it runs in a test.
import DielysCore
import DielysDesign
import DielysStore

@MainActor
public final class AppSession {
    /// What a session needs from outside itself.
    public struct Environment: Sendable {
        public var sync: any SyncAPI
        public var directory: any MemberDirectory
        /// A fresh single-use ticket for a socket (ADR 0009).
        public var mintTicket: @Sendable () async throws -> String
        /// A connection to `path` with that ticket, not yet started.
        public var openSocket: @MainActor @Sendable (_ path: String, _ ticket: String) throws -> any SocketConnection
        /// `POST /devices/token`.
        public var registerPush: @Sendable (RegisterDeviceRequest) async throws -> Void
        public var timers: @MainActor @Sendable () -> any Timers
        public var poster: @MainActor @Sendable () -> any NotificationPoster
        /// The words in the language the person chose, read each time they are needed.
        public var words: @MainActor @Sendable () -> Words
        /// Milliseconds since 1970.
        public var now: @MainActor @Sendable () -> Int64

        public init(
            sync: any SyncAPI,
            directory: any MemberDirectory,
            mintTicket: @escaping @Sendable () async throws -> String,
            openSocket: @escaping @MainActor @Sendable (_ path: String, _ ticket: String) throws -> any SocketConnection,
            registerPush: @escaping @Sendable (RegisterDeviceRequest) async throws -> Void,
            timers: @escaping @MainActor @Sendable () -> any Timers,
            poster: @escaping @MainActor @Sendable () -> any NotificationPoster,
            words: @escaping @MainActor @Sendable () -> Words,
            now: @escaping @MainActor @Sendable () -> Int64
        ) {
            self.sync = sync
            self.directory = directory
            self.mintTicket = mintTicket
            self.openSocket = openSocket
            self.registerPush = registerPush
            self.timers = timers
            self.poster = poster
            self.words = words
            self.now = now
        }

        /// Everything the server is asked comes from one client.
        public init(
            api: APIClient,
            openSocket: @escaping @MainActor @Sendable (_ path: String, _ ticket: String) throws -> any SocketConnection,
            timers: @escaping @MainActor @Sendable () -> any Timers,
            poster: @escaping @MainActor @Sendable () -> any NotificationPoster,
            words: @escaping @MainActor @Sendable () -> Words,
            now: @escaping @MainActor @Sendable () -> Int64
        ) {
            self.init(
                sync: api,
                directory: api,
                mintTicket: { try await api.mintSocketTicket() },
                openSocket: openSocket,
                registerPush: { try await api.registerPushToken($0) },
                timers: timers,
                poster: poster,
                words: words,
                now: now
            )
        }
    }

    /// Coming back to the app can be reported twice in the same moment. One
    /// sync answers both.
    static let sameMomentMilliseconds: Int64 = 250

    public let userId: String
    public let deviceId: String
    public let replica: Replica
    public let engine: SyncEngine
    public let repository: Repository
    public let notifier: ListNotifier

    private let store: SQLiteStore?
    private let environment: Environment
    private let timers: any Timers
    private var signals: AccountSocket?
    private var freshness: Freshness?
    private var lastAsked: Int64?
    private var lastRegistered: RegisterDeviceRequest?
    public private(set) var isActive = false
    public private(set) var isClosed = false

    /// Opens the account's data. A store that holds somebody else's data, or
    /// nobody's, is emptied and given to this account before anything reads
    /// it, so a phone handed on never shows the first person's lists to the
    /// second.
    ///
    /// - Parameter store: nil keeps everything in memory only, which is what
    ///   the app falls back to when the database cannot be opened: it still
    ///   works, and forgets when it is closed.
    public init(tokens: AuthTokens, store: SQLiteStore?, environment: Environment) throws {
        userId = tokens.userId
        deviceId = tokens.deviceId
        self.store = store
        self.environment = environment
        timers = environment.timers()

        let replica = Replica(persistence: store ?? NoPersistence())
        if let store { replica.load(try store.load(owner: tokens.userId)) }
        replica.accountUserId = tokens.userId
        self.replica = replica

        let engine = SyncEngine(replica: replica, api: environment.sync, timers: timers)
        self.engine = engine
        repository = Repository(
            replica: replica,
            deviceId: tokens.deviceId,
            onCommit: { [weak engine] in engine?.request(.drain) },
            now: environment.now
        )
        let notifier = ListNotifier(
            replica: replica,
            poster: environment.poster(),
            directory: environment.directory,
            words: environment.words
        )
        self.notifier = notifier

        // Whatever a run brought can be read now. While the app is on screen
        // nothing was recorded, so this finds nothing to post.
        engine.onRunFinished = { [weak notifier] in
            Task { await notifier?.postPending() }
        }

        // How this phone hears about a change made somewhere else while it is
        // open: the server says which list moved, the engine pulls it (ADR 0017).
        let signals = AccountSocket(
            dependencies: socketDependencies,
            timers: timers,
            // Never folded into a sync asked for a moment ago: that one may
            // have read the server before this socket was there to hear what
            // happened next.
            onOpen: { [weak self] in
                self?.freshness?.noteSync()
                self?.engine.request(.sync)
            },
            onSignal: { [weak engine] in engine?.hint($0) }
        )
        self.signals = signals
        freshness = Freshness(
            timers: timers,
            sync: { [weak self] in self?.syncNow() },
            connected: { [weak signals] in signals?.connected ?? false },
            visible: { [weak self] in self?.isActive ?? false },
            now: environment.now
        )
    }

    /// Whether the account socket is open and answering: while it is, a
    /// change made somewhere else arrives in about a second.
    public var isListening: Bool {
        signals?.connected ?? false
    }

    private var socketDependencies: SocketDependencies {
        SocketDependencies(mintTicket: environment.mintTicket, open: environment.openSocket)
    }

    // MARK: - What the app tells it

    /// The app is on screen: sync, and listen for what changes next.
    public func becameActive() {
        if isClosed { return }
        isActive = true
        replica.isOnScreen = true
        syncNow()
        signals?.start()
        freshness?.start()
    }

    /// The app left the screen. A run that is going finishes; nothing new is
    /// listened for, and from here on a change is news (ADR 0012).
    public func enteredBackground() {
        isActive = false
        replica.isOnScreen = false
        signals?.stop()
        freshness?.stop()
    }

    /// Woken in the background, by a push or by the system's own schedule:
    /// send what is queued, pull what is new, and post what that brought.
    /// Returns once all of that is done, which is when the app tells the
    /// system it has finished. True when it brought or sent something, which
    /// the system uses to decide how often to wake the app again.
    @discardableResult
    public func wake() async -> Bool {
        if isClosed { return false }
        let before = progress()
        engine.request(.sync)
        await engine.whenIdle()
        await notifier.postPending()
        return progress() != before
    }

    /// How far each list has been read and how much is still to send. A sync
    /// that moved neither brought nothing, however many writes it made on the
    /// way: every memberships answer is written down, changed or not.
    private func progress() -> [String: Int] {
        var marks = ["": replica.pendingCount]
        for list in replica.allLists() { marks[list.id] = replica.cursor(list.id) }
        return marks
    }

    /// A list is on screen: its notification and the lines behind it go.
    public func opened(listId: String) {
        notifier.forget(listId)
    }

    /// Tells the server where to send this phone's wake pushes (ADR 0023).
    /// Asked every time the app starts, because that is when the system hands
    /// over the token; sent only when it differs from what was last accepted.
    /// False when the server could not be told, which the next start retries.
    @discardableResult
    public func registerForPush(deviceToken: [UInt8], environment: ApnsEnvironment) async -> Bool {
        if isClosed { return false }
        let request = RegisterDeviceRequest(deviceToken: deviceToken, environment: environment)
        if request == lastRegistered { return true }
        do {
            try await self.environment.registerPush(request)
            lastRegistered = request
            return true
        } catch {
            return false
        }
    }

    /// The live channel for one list while it is on screen (ADR 0009). The
    /// caller starts it when the list appears and stops it when it goes.
    public func listSocket(
        for listId: String,
        onStatus: @escaping @MainActor (ListSocket.Status) -> Void
    ) -> ListSocket {
        ListSocket(
            listId: listId,
            deviceId: deviceId,
            cursor: { [weak replica] in replica?.cursor(listId) ?? 0 },
            dependencies: socketDependencies,
            timers: timers,
            onStatus: onStatus,
            onChange: { [weak engine] change in
                Task { await engine?.receive(change) }
            },
            // The server is ahead of this device: pull the difference over
            // HTTP, like any other catch-up (F5.6).
            onHelloOk: { [weak engine, weak replica] head in
                guard let engine, let replica, head > replica.cursor(listId) else { return }
                Task { _ = await engine.catchUp(listId) }
            }
        )
    }

    /// Signing out, or the session ended: stop everything. With `erase`,
    /// nothing of the account is left on the phone.
    public func close(erase: Bool) {
        isClosed = true
        isActive = false
        engine.stop()
        replica.close()
        signals?.stop()
        freshness?.stop()
        if erase { try? store?.erase() }
    }

    /// Everything that asks for a sync from outside the engine comes through
    /// here, so the timer underneath knows when one last went out.
    private func syncNow() {
        let now = environment.now()
        if let lastAsked, now - lastAsked < Self.sameMomentMilliseconds { return }
        lastAsked = now
        freshness?.noteSync()
        engine.request(.sync)
    }
}
