// The Swift client against the real server, over a real network: sign in,
// write, sync to a second device, hear about a change over the socket, and
// register for push. Everything else in this package is tested against fakes;
// this is what says the fakes and the server agree.
//
// It needs a server and an account, so it only runs when it is told where:
//
//   DIELYS_LIVE_URL       a development server, e.g. http://host.docker.internal:8787
//   DIELYS_LIVE_EMAIL     an account on it that has a password
//   DIELYS_LIVE_PASSWORD
//
// `scripts/swift.sh` passes the three through. Without them the suite is
// skipped, which is what happens in `verify.sh` and in CI. Never point it at
// production: it writes a list and leaves a device registered.
//
// On a Mac the whole of it runs, sockets included. On Linux the system has no
// WebSocket (see `URLSessionSocket.swift`), so there a change is fetched by
// waking the other install, as a push would, and the socket steps are left
// out. HTTP, sign-in, the outbox, catch-up and push registration are proven
// on both.
import Foundation
import Testing

@testable import DielysCore
@testable import DielysDesign
@testable import DielysPlatform
@testable import DielysRuntime
@testable import DielysStore

private enum Live {
    static let url = ProcessInfo.processInfo.environment["DIELYS_LIVE_URL"].flatMap(URL.init(string:))
    static let email = ProcessInfo.processInfo.environment["DIELYS_LIVE_EMAIL"] ?? ""
    static let password = ProcessInfo.processInfo.environment["DIELYS_LIVE_PASSWORD"] ?? ""
    static var configured: Bool { url != nil && !email.isEmpty && !password.isEmpty }

    #if canImport(Darwin)
        static let hasSockets = true
    #else
        static let hasSockets = false
    #endif
}

@MainActor
@Suite("Against a real server", .enabled(if: Live.configured), .serialized)
struct LiveServerTests {
    struct TimedOut: Error {
        let waitingFor: String
    }

    /// One install of the app: its own device id, session, database and sockets.
    private func install(_ name: String) async throws -> (session: AppSession, poster: FakePoster) {
        let base = try #require(Live.url)
        let api = APIClient(transport: URLSessionTransport(baseURL: base), store: MemoryTokenStore())
        let deviceId = "swift-live-\(name)-\(UUID().uuidString.lowercased())"
        let tokens = try await api.signIn(email: Live.email, password: Live.password, deviceId: deviceId)
        let poster = FakePoster()
        let timers = TaskTimers()
        let session = try AppSession(
            tokens: tokens,
            store: try SQLiteStore(path: ":memory:"),
            environment: AppSession.Environment(
                api: api,
                openSocket: URLSessionSocket.opener(baseURL: base),
                timers: { timers },
                poster: { poster },
                words: { Words(.en) },
                now: { Int64(Date().timeIntervalSince1970 * 1000) }
            )
        )
        return (session, poster)
    }

    private func wait(
        for what: String, seconds: Double = 15, until done: @MainActor () -> Bool
    ) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        while !done() {
            if Date() > deadline { throw TimedOut(waitingFor: what) }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    /// Waits for a change made elsewhere to reach `session`. With sockets,
    /// nothing asks: the server's signal is the only thing that can bring it.
    /// Without, the install is woken, as a push would wake it.
    private func arrives(
        _ what: String, at session: AppSession, when done: @MainActor () -> Bool
    ) async throws {
        if !Live.hasSockets {
            session.enteredBackground()
            await session.wake()
            session.becameActive()
        }
        try await wait(for: what, until: done)
    }

    @Test("two installs of one account: a write on one reaches the other, live")
    func endToEnd() async throws {
        let (phone, _) = try await install("a")
        let (tablet, _) = try await install("b")
        defer {
            phone.close(erase: true)
            tablet.close(erase: true)
        }

        phone.becameActive()
        tablet.becameActive()
        try await wait(for: "both to hear from the server") {
            phone.replica.hasMemberships && tablet.replica.hasMemberships
        }
        if Live.hasSockets {
            try await wait(for: "both account sockets to open") {
                phone.isListening && tablet.isListening
            }
        }

        // A list and an item made on the phone...
        let title = "Swift live \(UUID().uuidString.prefix(8))"
        let listId = phone.repository.createList(title: title)
        let first = try phone.repository.addTask(to: listId, title: "Milk", atTop: false)
        try await wait(for: "the phone's edits to be sent") { phone.replica.pendingCount == 0 }
        #expect(phone.replica.stuckCount == 0)

        // ...reach the tablet.
        try await arrives("the list to reach the tablet", at: tablet) {
            tablet.replica.list(listId)?.list?.title == title
                && tablet.replica.tasks(in: listId).map(\.id) == [first]
        }

        // And back the other way: ticked on the tablet, seen on the phone.
        try tablet.repository.setDone(first, done: true)
        try await wait(for: "the tablet's tick to be sent") { tablet.replica.pendingCount == 0 }
        try await arrives("the tick to reach the phone", at: phone) {
            phone.replica.task(first)?.done == true
        }

        // An open list has its own socket, which carries the change itself.
        if Live.hasSockets {
            var statuses: [ListSocket.Status] = []
            let live = phone.listSocket(for: listId) { statuses.append($0) }
            live.start()
            try await wait(for: "the list socket to say hello") { statuses.contains(.connected) }
            let second = try tablet.repository.addTask(to: listId, title: "Bread", atTop: false)
            try await wait(for: "the new item to reach the phone") {
                phone.replica.task(second)?.title == "Bread"
            }
            live.stop()
        }

        // The server takes this phone's push token (ADR 0023), in the shape
        // the fixture pins.
        let registered = await phone.registerForPush(
            deviceToken: (0..<32).map { _ in UInt8.random(in: 0...255) }, environment: .sandbox)
        #expect(registered)

        // Tidy up: the list goes, and the tablet hears that too.
        phone.repository.deleteList(listId)
        try await wait(for: "the delete to be sent") { phone.replica.pendingCount == 0 }
        try await arrives("the delete to reach the tablet", at: tablet) {
            tablet.replica.list(listId)?.list?.deletedAt != nil || tablet.replica.list(listId) == nil
        }
    }

    @Test("a wrong password is refused, and says only that")
    func wrongPassword() async throws {
        let base = try #require(Live.url)
        let api = APIClient(transport: URLSessionTransport(baseURL: base), store: MemoryTokenStore())
        await #expect(throws: APIError.self) {
            try await api.signIn(email: Live.email, password: "not-the-password-at-all", deviceId: "swift-live-x")
        }
        #expect(await api.session == nil)
    }
}
