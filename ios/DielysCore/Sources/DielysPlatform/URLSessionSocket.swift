// A WebSocket for real: `SocketConnection` over the system's own. What is
// said over it, when to reconnect and when to give a silent one up are all in
// `AccountSocket` and `ListSocket`; this opens one connection, once.
//
// It compiles on Linux but does not connect there: the Foundation that ships
// for Linux answers "WebSockets not supported by libcurl". So this file is
// the one part of the network code that only a Mac or a phone can prove
// (`LiveServerTests`).
import DielysCore
import Foundation

#if canImport(FoundationNetworking)
    import FoundationNetworking
#endif

@MainActor
public final class URLSessionSocket: SocketConnection {
    public var onOpen: (@MainActor () -> Void)?
    public var onText: (@MainActor (String) -> Void)?
    public var onClose: (@MainActor () -> Void)?

    private let session: URLSession
    private let task: URLSessionWebSocketTask
    private let events: Events
    private var finished = false

    /// What opens a socket for `AppSession`: `path` on the server at
    /// `baseURL`, with the single-use ticket in the query (ADR 0009). The
    /// ticket is the only place a credential is ever put in a URL, which is
    /// why it lasts seconds and works once.
    public static func opener(
        baseURL: URL
    ) -> @MainActor @Sendable (_ path: String, _ ticket: String) throws -> any SocketConnection {
        { path, ticket in
            guard var parts = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
                throw URLError(.badURL)
            }
            parts.scheme = parts.scheme == "http" ? "ws" : "wss"
            var base = parts.path
            while base.hasSuffix("/") { base.removeLast() }
            parts.path = base + path
            parts.queryItems = [URLQueryItem(name: "ticket", value: ticket)]
            guard let url = parts.url else { throw URLError(.badURL) }
            return URLSessionSocket(url: url)
        }
    }

    public init(url: URL) {
        let events = Events()
        // A session of its own, so its delegate hears this socket and no other.
        let session = URLSession(configuration: .ephemeral, delegate: events, delegateQueue: nil)
        self.events = events
        self.session = session
        task = session.webSocketTask(with: url)
        events.opened = { [weak self] in
            Task { @MainActor in self?.didOpen() }
        }
        events.closed = { [weak self] in
            Task { @MainActor in self?.finish(notify: true) }
        }
    }

    public func start() {
        task.resume()
        listen()
    }

    public func send(_ text: String) {
        if finished { return }
        task.send(.string(text)) { [weak self] error in
            guard error != nil else { return }
            Task { @MainActor in self?.finish(notify: true) }
        }
    }

    /// Closed from this side. The owner has already let go of it, so it is
    /// not told.
    public func close() {
        finish(notify: false)
    }

    private func didOpen() {
        if finished { return }
        onOpen?()
    }

    private func listen() {
        task.receive { [weak self] result in
            Task { @MainActor in
                guard let self, !self.finished else { return }
                switch result {
                case .success(.string(let text)):
                    self.onText?(text)
                    self.listen()
                case .success:
                    // The server only ever sends text. Anything else is ignored.
                    self.listen()
                case .failure:
                    self.finish(notify: true)
                }
            }
        }
    }

    private func finish(notify: Bool) {
        if finished { return }
        finished = true
        task.cancel(with: .goingAway, reason: nil)
        // A session holds its delegate until it is invalidated.
        session.invalidateAndCancel()
        if notify { onClose?() }
    }

    /// What the system reports about the connection, on whatever queue it likes.
    private final class Events: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
        var opened: (@Sendable () -> Void)?
        var closed: (@Sendable () -> Void)?

        func urlSession(
            _ session: URLSession,
            webSocketTask: URLSessionWebSocketTask,
            didOpenWithProtocol protocol: String?
        ) {
            opened?()
        }

        func urlSession(
            _ session: URLSession,
            webSocketTask: URLSessionWebSocketTask,
            didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
            reason: Data?
        ) {
            closed?()
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
            closed?()
        }
    }
}
