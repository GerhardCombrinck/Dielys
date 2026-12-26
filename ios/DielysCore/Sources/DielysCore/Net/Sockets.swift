// The two sockets, without the socket: when to connect, when to give up on a
// connection, how long to wait before the next, and what each message means.
// The Swift port of the web client's `api/accountSocket.ts` and `api/socket.ts`.
//
// `SocketConnection` is the part that touches the network. The app's is a few
// lines over the system's WebSocket; a test's is an object it can open, feed
// and close by hand.
//
// Neither socket is the source of truth. Everything they lead to still
// arrives over HTTP through `Replica.apply` (F5.6), and `Freshness` keeps a
// timer running underneath.
import Foundation

/// One WebSocket connection, used once. Nothing is sent or received before
/// `start`, so the handlers can be set first.
@MainActor
public protocol SocketConnection: AnyObject {
    var onOpen: (@MainActor () -> Void)? { get set }
    var onText: (@MainActor (String) -> Void)? { get set }
    /// Closed by either side, or failed. Called at most once.
    var onClose: (@MainActor () -> Void)? { get set }
    func start()
    func send(_ text: String)
    func close()
}

/// What opens a connection: a ticket first (ADR 0009), then the socket.
public struct SocketDependencies: Sendable {
    /// A fresh single-use ticket. Every connection spends one.
    public var mintTicket: @Sendable () async throws -> String
    /// A connection to `path` with that ticket, not yet started.
    public var open: @MainActor @Sendable (_ path: String, _ ticket: String) throws -> any SocketConnection

    public init(
        mintTicket: @escaping @Sendable () async throws -> String,
        open: @escaping @MainActor @Sendable (_ path: String, _ ticket: String) throws -> any SocketConnection
    ) {
        self.mintTicket = mintTicket
        self.open = open
    }
}

/// Reads one frame from the account socket. Nil for a frame that is not a
/// signal at all: the `pong` that answers this client's ping, or anything
/// that is not a JSON object with a `type`. Everything else that is not
/// recognisably a `list-changed` is a plain hint to sync (F2).
public func parseSignal(_ text: String) -> AccountSignal? {
    if text == "pong" { return nil }
    let data = Data(text.utf8)
    if let signal = try? JSONDecoder().decode(AccountSignal.self, from: data) { return signal }
    struct Typed: Decodable {
        var type: String
    }
    guard let typed = try? JSONDecoder().decode(Typed.self, from: data) else { return nil }
    // A known type with fields this build cannot read.
    return .unknown(type: typed.type)
}

/// The one socket a device holds for its whole account (ADR 0017). The server
/// says "this list changed" or "your lists changed" down it, with no content,
/// and `SyncEngine.hint` goes and looks.
@MainActor
public final class AccountSocket {
    public static let path = "/auth/signals"
    public static let initialBackoffMilliseconds = 1000
    /// A minute: this socket lives as long as the app is open, and every
    /// attempt spends a ticket.
    public static let maxBackoffMilliseconds = 60_000
    /// A socket can die without saying so (H3.11). One ping per interval; an
    /// interval that ends with the last ping unanswered is a dead socket.
    public static let pingEveryMilliseconds = 30_000

    private let dependencies: SocketDependencies
    private let timers: any Timers
    private let onOpen: @MainActor () -> Void
    private let onSignal: @MainActor (AccountSignal) -> Void
    private var connection: (any SocketConnection)?
    private var stopped = true
    private var isOpen = false
    private var awaitingPong = false
    private var backoff = AccountSocket.initialBackoffMilliseconds
    private var reconnectTimer: (any TimerHandle)?
    private var pingTimer: (any TimerHandle)?

    /// - Parameters:
    ///   - onOpen: the socket is open. Whatever was sent while it was not was missed, so sync.
    public init(
        dependencies: SocketDependencies,
        timers: any Timers,
        onOpen: @escaping @MainActor () -> Void,
        onSignal: @escaping @MainActor (AccountSignal) -> Void
    ) {
        self.dependencies = dependencies
        self.timers = timers
        self.onOpen = onOpen
        self.onSignal = onSignal
    }

    /// Open and answering: what decides how fast the timer underneath runs.
    public var connected: Bool {
        isOpen
    }

    public func start() {
        if !stopped { return }
        stopped = false
        Task { await self.connect() }
    }

    public func stop() {
        stopped = true
        reconnectTimer?.cancel()
        reconnectTimer = nil
        let current = connection
        release()
        current?.close()
    }

    private func connect() async {
        if stopped { return }
        let ticket: String
        do {
            ticket = try await dependencies.mintTicket()
        } catch {
            scheduleReconnect()
            return
        }
        if stopped { return }

        let socket: any SocketConnection
        do {
            socket = try dependencies.open(Self.path, ticket)
        } catch {
            scheduleReconnect()
            return
        }
        connection = socket

        socket.onOpen = { [weak self, weak socket] in
            guard let self, let socket, self.connection === socket else { return }
            self.isOpen = true
            self.backoff = Self.initialBackoffMilliseconds
            self.awaitingPong = false
            self.pingTimer = self.timers.every(milliseconds: Self.pingEveryMilliseconds) {
                [weak self, weak socket] in
                guard let self, let socket else { return }
                self.ping(socket)
            }
            self.onOpen()
        }
        socket.onText = { [weak self, weak socket] text in
            guard let self, let socket, self.connection === socket else { return }
            // Anything at all from the server proves the socket is alive.
            self.awaitingPong = false
            if let signal = parseSignal(text) { self.onSignal(signal) }
        }
        socket.onClose = { [weak self, weak socket] in
            // Already let go of, by `stop` or a missed pong.
            guard let self, let socket, self.connection === socket else { return }
            self.release()
            self.scheduleReconnect()
        }
        socket.start()
    }

    private func ping(_ socket: any SocketConnection) {
        guard connection === socket else { return }
        if awaitingPong {
            // A whole interval with no answer. Closing a dead connection can
            // take a long time to be reported, so let go of it now.
            release()
            socket.close()
            scheduleReconnect()
            return
        }
        awaitingPong = true
        socket.send("ping")
    }

    /// Forgets the current connection without closing it.
    private func release() {
        connection = nil
        isOpen = false
        pingTimer?.cancel()
        pingTimer = nil
    }

    private func scheduleReconnect() {
        if stopped || reconnectTimer != nil { return }
        let delay = backoff
        backoff = min(backoff * 2, Self.maxBackoffMilliseconds)
        reconnectTimer = timers.after(milliseconds: delay) { [weak self] in
            guard let self else { return }
            self.reconnectTimer = nil
            Task { await self.connect() }
        }
    }
}

/// The live channel for one open list (ADR 0009). It only says "something
/// changed" while the list is on screen, so the screen never has to poll.
@MainActor
public final class ListSocket {
    public enum Status: Sendable {
        case connecting
        case connected
        case reconnecting
    }

    public static let initialBackoffMilliseconds = 1000
    public static let maxBackoffMilliseconds = 15_000

    private let listId: String
    private let deviceId: String
    private let cursor: @MainActor () -> Int
    private let dependencies: SocketDependencies
    private let timers: any Timers
    private let onStatus: @MainActor (Status) -> Void
    private let onChange: @MainActor (ChangeEnvelope) -> Void
    private let onHelloOk: @MainActor (Int) -> Void
    private var connection: (any SocketConnection)?
    private var stopped = true
    private var backoff = ListSocket.initialBackoffMilliseconds
    private var reconnectTimer: (any TimerHandle)?

    /// - Parameters:
    ///   - cursor: this device's cursor for the list, read at each connect.
    ///   - onHelloOk: the server's newest seq, so the caller can notice a gap
    ///     between its cursor and that and pull it over HTTP.
    public init(
        listId: String,
        deviceId: String,
        cursor: @escaping @MainActor () -> Int,
        dependencies: SocketDependencies,
        timers: any Timers,
        onStatus: @escaping @MainActor (Status) -> Void,
        onChange: @escaping @MainActor (ChangeEnvelope) -> Void,
        onHelloOk: @escaping @MainActor (Int) -> Void
    ) {
        self.listId = listId
        self.deviceId = deviceId
        self.cursor = cursor
        self.dependencies = dependencies
        self.timers = timers
        self.onStatus = onStatus
        self.onChange = onChange
        self.onHelloOk = onHelloOk
    }

    public var path: String {
        "/lists/\(listId.escapedForURL)/ws"
    }

    public func start() {
        if !stopped { return }
        stopped = false
        Task { await self.connect() }
    }

    public func stop() {
        stopped = true
        reconnectTimer?.cancel()
        reconnectTimer = nil
        let current = connection
        connection = nil
        current?.close()
    }

    private func connect() async {
        if stopped { return }
        onStatus(backoff == Self.initialBackoffMilliseconds ? .connecting : .reconnecting)

        let ticket: String
        do {
            ticket = try await dependencies.mintTicket()
        } catch {
            scheduleReconnect()
            return
        }
        if stopped { return }

        let socket: any SocketConnection
        do {
            socket = try dependencies.open(path, ticket)
        } catch {
            scheduleReconnect()
            return
        }
        connection = socket

        socket.onOpen = { [weak self, weak socket] in
            guard let self, let socket, self.connection === socket else { return }
            let hello = ClientHello(listId: self.listId, cursor: self.cursor(), deviceId: self.deviceId)
            guard let data = try? JSONEncoder().encode(hello) else { return }
            socket.send(String(decoding: data, as: UTF8.self))
        }
        socket.onText = { [weak self, weak socket] text in
            guard let self, let socket, self.connection === socket else { return }
            guard let message = try? JSONDecoder().decode(ServerMessage.self, from: Data(text.utf8)) else {
                return
            }
            self.receive(message)
        }
        socket.onClose = { [weak self, weak socket] in
            // Replaced by a newer connection already, or stopped.
            guard let self, let socket, self.connection === socket else { return }
            self.connection = nil
            self.scheduleReconnect()
        }
        socket.start()
    }

    private func receive(_ message: ServerMessage) {
        switch message {
        case .helloOk(let hello):
            backoff = Self.initialBackoffMilliseconds
            onStatus(.connected)
            onHelloOk(hello.maxSeq)
        case .change(let message):
            onChange(message.change)
        default:
            // This client never sends a mutation or a catch-up over the
            // socket, so nothing else is expected. A stray one is not fatal:
            // the next catch-up still converges (F5.6).
            return
        }
    }

    private func scheduleReconnect() {
        if stopped || reconnectTimer != nil { return }
        onStatus(.reconnecting)
        reconnectTimer = timers.after(milliseconds: backoff) { [weak self] in
            guard let self else { return }
            self.reconnectTimer = nil
            self.backoff = min(self.backoff * 2, Self.maxBackoffMilliseconds)
            Task { await self.connect() }
        }
    }
}
