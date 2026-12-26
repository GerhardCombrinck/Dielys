// The timer underneath the account socket (ADR 0017). The socket is how this
// device normally hears that something changed elsewhere while the app is
// open. This is what still finds out when the socket is down, blocked by a
// network that will not carry one, or has quietly lost a signal. The Swift
// port of the web client's `data/freshness.ts`.
//
// Only while the app is on screen. In the background the wake push and the
// system's background refresh do this job, and there is nobody to show a
// fresher list to.

@MainActor
public final class Freshness {
    /// No socket: this is the only way a change made elsewhere shows up.
    public static let fallbackSyncMilliseconds: Int64 = 20_000
    /// Socket up: a floor under signals that were lost, nothing more.
    public static let floorSyncMilliseconds: Int64 = 5 * 60_000
    /// How often the question is asked: the timer's resolution, not its period.
    public static let tickMilliseconds = 5000

    private let timers: any Timers
    private let sync: @MainActor () -> Void
    private let connected: @MainActor () -> Bool
    private let visible: @MainActor () -> Bool
    private let now: @MainActor () -> Int64
    private var timer: (any TimerHandle)?
    private var lastSync: Int64 = 0

    /// - Parameters:
    ///   - connected: whether the account socket is open and answering.
    ///   - visible: whether the app is on screen.
    ///   - now: milliseconds, from any fixed point.
    public init(
        timers: any Timers,
        sync: @escaping @MainActor () -> Void,
        connected: @escaping @MainActor () -> Bool,
        visible: @escaping @MainActor () -> Bool,
        now: @escaping @MainActor () -> Int64
    ) {
        self.timers = timers
        self.sync = sync
        self.connected = connected
        self.visible = visible
        self.now = now
    }

    public func start() {
        if timer != nil { return }
        lastSync = now()
        timer = timers.every(milliseconds: Self.tickMilliseconds) { [weak self] in self?.tick() }
    }

    public func stop() {
        timer?.cancel()
        timer = nil
    }

    /// A sync was asked for some other reason (the app coming forward, the
    /// socket opening), so the wait starts again from now.
    public func noteSync() {
        lastSync = now()
    }

    private func tick() {
        if !visible() { return }
        let every = connected() ? Self.floorSyncMilliseconds : Self.fallbackSyncMilliseconds
        let current = now()
        if current - lastSync < every { return }
        lastSync = current
        sync()
    }
}
