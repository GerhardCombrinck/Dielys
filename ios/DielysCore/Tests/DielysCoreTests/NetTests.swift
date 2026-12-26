// The API client and the two sockets, against a transport and a socket that
// are plain objects. What is tested is what they decide: which header, when to
// exchange the refresh token and when not to, what ends a session, and when a
// socket gives up on a connection.
import Foundation
import Testing

@testable import DielysCore
@testable import DielysPlatform

/// A server reduced to its token rules: one access token and one refresh
/// token are good at a time, and a refresh replaces both.
actor FakeTransport: HTTPTransport {
    struct Unreachable: Error {}

    private(set) var requests: [HTTPRequest] = []
    private var generation = 1
    private var answers: [String: HTTPResponse] = [:]
    private var refreshStatus = 200
    private var refreshUnreachable = false

    var validAccess: String { "access-\(generation)" }
    var validRefresh: String { "refresh-\(generation)" }
    var refreshCalls: Int { requests.filter { $0.path == "/auth/refresh" }.count }

    /// What `METHOD path` answers once the caller is let in. Anything else answers `{}`.
    func answer(_ route: String, status: Int = 200, _ json: String = "{}") {
        answers[route] = HTTPResponse(status: status, body: Data(json.utf8))
    }

    func refuseRefresh(with status: Int) { refreshStatus = status }
    func loseRefresh() { refreshUnreachable = true }
    /// The access token stops working, as it does after fifteen minutes.
    func expireAccess() { generation += 100 }

    func last() -> HTTPRequest? { requests.last }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.append(request)
        // Let a second caller in before this one is answered.
        for _ in 0..<5 { await Task.yield() }

        if request.path == "/auth/refresh" {
            if refreshUnreachable { throw Unreachable() }
            if refreshStatus != 200 {
                return HTTPResponse(status: refreshStatus, body: Data(#"{"code":"token-expired"}"#.utf8))
            }
            generation += 1
            let pair = TokenPair(
                accessToken: validAccess,
                refreshToken: validRefresh,
                expiresIn: 900,
                userId: "user-1"
            )
            return HTTPResponse(status: 200, body: try JSONEncoder().encode(pair))
        }
        if let presented = request.headers["authorization"], presented != "Bearer \(validAccess)" {
            return HTTPResponse(status: 401, body: Data(#"{"code":"token-expired"}"#.utf8))
        }
        return answers["\(request.method) \(request.path)"] ?? HTTPResponse(status: 200, body: Data("{}".utf8))
    }
}

final class MemoryTokenStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: AuthTokens?
    private var saved = 0

    init(_ tokens: AuthTokens? = nil) {
        self.tokens = tokens
    }

    func load() -> AuthTokens? {
        lock.withLock { tokens }
    }

    func save(_ tokens: AuthTokens?) {
        lock.withLock {
            self.tokens = tokens
            saved += 1
        }
    }

    var saves: Int {
        lock.withLock { saved }
    }
}

final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var raised = false

    func raise() { lock.withLock { raised = true } }
    var isRaised: Bool { lock.withLock { raised } }
}

private let signedIn = AuthTokens(
    accessToken: "access-1",
    refreshToken: "refresh-1",
    deviceId: "device-1",
    userId: "user-1"
)

@Suite("The API client")
struct APIClientTests {
    private func json(_ data: Data?) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: try #require(data))
    }

    @Test("a signed-in call carries the access token, and a body says it is JSON")
    func headers() async throws {
        let transport = FakeTransport()
        let client = APIClient(transport: transport, store: MemoryTokenStore(signedIn))

        try await client.setListPosition(SetListPositionRequest(listId: "l1", position: "a0"))

        let request = try #require(await transport.last())
        #expect(request.method == "POST")
        #expect(request.path == "/auth/memberships/position")
        #expect(request.headers == ["authorization": "Bearer access-1", "content-type": "application/json"])
        #expect(try json(request.body) == .object(["listId": .string("l1"), "position": .string("a0")]))
    }

    @Test("asking for a sign-in email sends no token and no purpose")
    func signInEmail() async throws {
        let transport = FakeTransport()
        await transport.answer("POST /auth/magic/request", #"{"expiresIn":900,"requestId":"r1"}"#)
        let client = APIClient(transport: transport, store: MemoryTokenStore(signedIn))

        let answer = try await client.requestMagicLink(email: "anna@example.com")

        #expect(answer == RequestMagicLinkResponse(expiresIn: 900, requestId: "r1"))
        let request = try #require(await transport.last())
        #expect(request.headers["authorization"] == nil)
        #expect(try json(request.body) == .object(["email": .string("anna@example.com")]))
    }

    @Test("signing in with the code keeps the session and saves it")
    func signInWithCode() async throws {
        let transport = FakeTransport()
        await transport.answer(
            "POST /auth/magic/verify-code",
            #"{"accessToken":"access-1","refreshToken":"refresh-1","expiresIn":900,"userId":"user-9"}"#
        )
        let store = MemoryTokenStore()
        let client = APIClient(transport: transport, store: store)

        let session = try await client.signIn(email: "anna@example.com", code: "997218", deviceId: "device-7")

        #expect(session.userId == "user-9")
        #expect(session.deviceId == "device-7")
        #expect(store.load() == session)
        #expect(await client.session == session)
    }

    @Test("an expired access token is exchanged once, and the call goes through")
    func refreshAndRetry() async throws {
        let transport = FakeTransport()
        await transport.expireAccess()
        await transport.answer("GET /auth/password", #"{"hasPassword":true}"#)
        let store = MemoryTokenStore(signedIn)
        let client = APIClient(transport: transport, store: store)

        let status = try await client.passwordStatus()

        #expect(status.hasPassword)
        #expect(await transport.refreshCalls == 1)
        let saved = try #require(store.load())
        #expect(saved.accessToken == (await transport.validAccess))
        #expect(saved.refreshToken == (await transport.validRefresh))
        #expect(saved.deviceId == "device-1")
        let refresh = try #require(await transport.requests.first { $0.path == "/auth/refresh" })
        #expect(refresh.headers["authorization"] == nil)
        #expect(
            try json(refresh.body)
                == .object(["refreshToken": .string("refresh-1"), "deviceId": .string("device-1")])
        )
    }

    @Test("two calls that meet a 401 together spend the refresh token once (L1)")
    func refreshIsShared() async throws {
        let transport = FakeTransport()
        await transport.expireAccess()
        await transport.answer("GET /auth/memberships", #"{"memberships":[]}"#)
        await transport.answer("GET /auth/sync-settings", #"{"enabled":true,"intervalMinutes":30}"#)
        let client = APIClient(transport: transport, store: MemoryTokenStore(signedIn))

        async let first: [Membership] = client.memberships()
        async let second: SyncSettings = client.syncSettings()
        async let third: Void = client.claim(listId: "l1")
        _ = try await (first, second, third)

        #expect(await transport.refreshCalls == 1)
    }

    @Test("a refused refresh token ends the session")
    func refreshRefused() async throws {
        let transport = FakeTransport()
        await transport.expireAccess()
        await transport.refuseRefresh(with: 401)
        let store = MemoryTokenStore(signedIn)
        let client = APIClient(transport: transport, store: store)
        let ended = Flag()
        await client.onSessionEnded { ended.raise() }

        await #expect(throws: APIError(status: 401, code: "token-expired")) {
            _ = try await client.memberships()
        }
        #expect(await client.session == nil)
        #expect(store.load() == nil)
        #expect(ended.isRaised)
    }

    @Test("a rate-limited refresh leaves the session alone")
    func refreshRateLimited() async throws {
        let transport = FakeTransport()
        await transport.expireAccess()
        await transport.refuseRefresh(with: 429)
        let store = MemoryTokenStore(signedIn)
        let client = APIClient(transport: transport, store: store)
        let ended = Flag()
        await client.onSessionEnded { ended.raise() }

        await #expect(throws: APIError.self) { _ = try await client.memberships() }
        #expect(store.load() == signedIn)
        #expect(!ended.isRaised)
    }

    @Test("a refresh that never got an answer leaves the session alone, and is worth retrying")
    func refreshUnreachable() async throws {
        let transport = FakeTransport()
        await transport.expireAccess()
        await transport.loseRefresh()
        let store = MemoryTokenStore(signedIn)
        let client = APIClient(transport: transport, store: store)

        do {
            _ = try await client.memberships()
            Issue.record("the call should have failed")
        } catch {
            #expect(!(error is APIError))
            #expect(SyncFailure.classify(error).outcome == .retry)
        }
        #expect(store.load() == signedIn)
    }

    @Test("a refusal is thrown with its status and code, and no code means internal")
    func errors() async throws {
        let transport = FakeTransport()
        await transport.answer("PUT /auth/password", status: 403, #"{"code":"invalid-credentials"}"#)
        await transport.answer("GET /auth/sync-settings", status: 502, "<html>bad gateway</html>")
        let client = APIClient(transport: transport, store: MemoryTokenStore(signedIn))

        await #expect(throws: APIError(status: 403, code: "invalid-credentials")) {
            try await client.setPassword("a long enough one", currentPassword: "wrong")
        }
        await #expect(throws: APIError(status: 502, code: "internal")) {
            _ = try await client.syncSettings()
        }
        // A 403 is not a session that needs refreshing.
        #expect(await transport.refreshCalls == 0)
    }

    @Test("the routes sync uses")
    func syncRoutes() async throws {
        let transport = FakeTransport()
        await transport.answer("GET /auth/memberships", #"{"memberships":[]}"#)
        await transport.answer(
            "GET /lists/list%201/changes?since=4",
            #"{"type":"catch-up-response","listId":"list 1","since":4,"changes":[],"maxSeq":4,"truncated":false}"#
        )
        let client = APIClient(transport: transport, store: MemoryTokenStore(signedIn))

        #expect(try await client.memberships().isEmpty)
        #expect(try await client.changes(listId: "list 1", since: 4).maxSeq == 4)
        try await client.claim(listId: "l1")
        #expect(await transport.last() == HTTPRequest(
            method: "POST",
            path: "/lists/l1",
            headers: ["authorization": "Bearer access-1"]
        ))
    }

    @Test("the routes sharing uses")
    func sharingRoutes() async throws {
        let transport = FakeTransport()
        await transport.answer(
            "GET /lists/l1/members",
            #"{"members":[{"userId":"u1","email":"anna@example.com","role":"owner"}]}"#
        )
        let client = APIClient(transport: transport, store: MemoryTokenStore(signedIn))

        #expect(try await client.members(of: "l1").map(\.role) == [.owner])
        try await client.removeMember("u/2", from: "l1")
        let request = try #require(await transport.last())
        #expect(request.method == "DELETE")
        #expect(request.path == "/lists/l1/members/u%2F2")
    }

    @Test("inviting somebody and accepting an invite")
    func inviteRoutes() async throws {
        let transport = FakeTransport()
        await transport.answer("POST /lists/l1/invite", #"{"expiresIn":604800}"#)
        await transport.answer("POST /invites/accept", #"{"listId":"l1","role":"member","alreadyMember":false}"#)
        let client = APIClient(transport: transport, store: MemoryTokenStore(signedIn))

        let invite = try await client.createInvite(listId: "l1", email: "ben@example.com", listTitle: "Groceries")
        #expect(invite == CreateInviteResponse(expiresIn: 604_800))
        #expect(try json(await transport.last()?.body) == .object([
            "listId": .string("l1"), "email": .string("ben@example.com"), "listTitle": .string("Groceries"),
        ]))

        let joined = try await client.acceptInvite(token: "invite-token")
        #expect(joined == AcceptInviteResponse(listId: "l1", role: .member, alreadyMember: false))
        let request = try #require(await transport.last())
        #expect(request.headers["authorization"] == "Bearer access-1")
        #expect(try json(request.body) == .object(["inviteToken": .string("invite-token")]))
    }

    @Test("signing in with the token from a tapped link, and asking whether the email arrived")
    func signInWithLink() async throws {
        let transport = FakeTransport()
        await transport.answer("GET /auth/magic/status?requestId=r%201", #"{"delivered":true}"#)
        await transport.answer(
            "POST /auth/magic/verify",
            #"{"accessToken":"access-1","refreshToken":"refresh-1","expiresIn":900,"userId":"user-9"}"#
        )
        let store = MemoryTokenStore()
        let client = APIClient(transport: transport, store: store)

        #expect(try await client.magicLinkStatus(requestId: "r 1").delivered)
        #expect(await transport.last()?.headers["authorization"] == nil)

        let session = try await client.signIn(linkToken: "link-token", deviceId: "device-7")
        #expect(store.load() == session)
        // No password was chosen, so none is sent: not even as null (F5.4).
        #expect(try json(await transport.last()?.body) == .object([
            "token": .string("link-token"), "deviceId": .string("device-7"),
        ]))
    }

    @Test("changing a sync setting sends only what changed")
    func syncSettings() async throws {
        let transport = FakeTransport()
        await transport.answer("PATCH /auth/sync-settings", #"{"enabled":true,"intervalMinutes":60}"#)
        let client = APIClient(transport: transport, store: MemoryTokenStore(signedIn))

        let settings = try await client.patchSyncSettings(SyncSettingsPatch(intervalMinutes: 60))

        #expect(settings == SyncSettings(enabled: true, intervalMinutes: 60))
        #expect(try json(await transport.last()?.body) == .object(["intervalMinutes": .number(60)]))
    }

    @Test("a socket ticket is asked for with a POST")
    func ticket() async throws {
        let transport = FakeTransport()
        await transport.answer("POST /auth/ws-ticket", #"{"ticket":"t1","expiresIn":60}"#)
        let client = APIClient(transport: transport, store: MemoryTokenStore(signedIn))

        #expect(try await client.mintSocketTicket() == "t1")
    }

    @Test("deleting the account forgets the session here too")
    func deleteAccount() async throws {
        let transport = FakeTransport()
        await transport.answer("DELETE /account", status: 204, "")
        let store = MemoryTokenStore(signedIn)
        let client = APIClient(transport: transport, store: store)

        try await client.deleteAccount()

        #expect(store.load() == nil)
        #expect(await client.session == nil)
    }

    @Test("a device token is written as lowercase hex")
    func deviceToken() {
        let request = RegisterDeviceRequest(deviceToken: [0x00, 0x0f, 0xa1, 0xff], environment: .sandbox)
        #expect(request.apnsToken == "000fa1ff")
    }
}

/// A socket a test opens, feeds and closes by hand.
@MainActor
final class FakeSocket: SocketConnection {
    var onOpen: (@MainActor () -> Void)?
    var onText: (@MainActor (String) -> Void)?
    var onClose: (@MainActor () -> Void)?
    let path: String
    let ticket: String
    private(set) var started = false
    private(set) var closed = false
    private(set) var sent: [String] = []

    init(path: String, ticket: String) {
        self.path = path
        self.ticket = ticket
    }

    func start() { started = true }
    func send(_ text: String) { sent.append(text) }
    func close() { closed = true }
}

/// Hands out tickets and sockets, and keeps what it handed out.
@MainActor
final class SocketWorld {
    struct NoTicket: Error {}

    let timers = ManualTimers()
    private(set) var sockets: [FakeSocket] = []
    private(set) var minted = 0
    var failMint = false

    var dependencies: SocketDependencies {
        SocketDependencies(
            mintTicket: { [self] in try await mint() },
            open: { [self] path, ticket in
                let socket = FakeSocket(path: path, ticket: ticket)
                sockets.append(socket)
                return socket
            }
        )
    }

    private func mint() throws -> String {
        if failMint { throw NoTicket() }
        minted += 1
        return "ticket-\(minted)"
    }

    func settle() async {
        for _ in 0..<50 { await Task.yield() }
    }
}

@MainActor
@Suite("The account socket (ADR 0017)")
struct AccountSocketTests {
    private final class Heard {
        var opens = 0
        var signals: [AccountSignal] = []
    }

    private func make(_ world: SocketWorld, _ heard: Heard) -> AccountSocket {
        AccountSocket(
            dependencies: world.dependencies,
            timers: world.timers,
            onOpen: { heard.opens += 1 },
            onSignal: { heard.signals.append($0) }
        )
    }

    @Test("it connects with a fresh ticket, and opening is a reason to sync")
    func connects() async throws {
        let world = SocketWorld()
        let heard = Heard()
        let socket = make(world, heard)

        socket.start()
        await world.settle()
        let connection = try #require(world.sockets.first)
        #expect(connection.path == "/auth/signals")
        #expect(connection.ticket == "ticket-1")
        #expect(connection.started)
        #expect(!socket.connected)

        connection.onOpen?()
        #expect(socket.connected)
        #expect(heard.opens == 1)
    }

    @Test("a signal is passed on, and a pong is not one")
    func signals() async throws {
        let world = SocketWorld()
        let heard = Heard()
        let socket = make(world, heard)
        socket.start()
        await world.settle()
        let connection = try #require(world.sockets.first)
        connection.onOpen?()

        connection.onText?(#"{"type":"list-changed","listId":"l1","seq":7}"#)
        connection.onText?("pong")
        connection.onText?(#"{"type":"memberships-changed"}"#)
        connection.onText?(#"{"type":"list-changed","listId":"l1"}"#)
        connection.onText?("not json")

        #expect(heard.signals == [
            .listChanged(listId: "l1", seq: 7),
            .membershipsChanged,
            .unknown(type: "list-changed"),
        ])
    }

    @Test("a closed socket is reopened, each wait twice the last, with a new ticket each time")
    func reconnects() async throws {
        let world = SocketWorld()
        let socket = make(world, Heard())
        socket.start()
        await world.settle()

        var waits: [Int] = []
        for _ in 0..<8 {
            try #require(world.sockets.last).onClose?()
            waits.append(try #require(world.timers.fire()))
            await world.settle()
        }

        #expect(waits == [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000])
        #expect(world.sockets.map(\.ticket) == (1...9).map { "ticket-\($0)" })
        #expect(!socket.connected)
    }

    @Test("opening starts the wait from a second again")
    func openResetsBackoff() async throws {
        let world = SocketWorld()
        let socket = make(world, Heard())
        socket.start()
        await world.settle()
        try #require(world.sockets.last).onClose?()
        world.timers.fire()
        await world.settle()
        try #require(world.sockets.last).onClose?()
        #expect(world.timers.pending == [2000])
        world.timers.fire()
        await world.settle()

        let connection = try #require(world.sockets.last)
        connection.onOpen?()
        connection.onClose?()

        #expect(world.timers.pending == [1000])
    }

    @Test("no ticket is tried again later, like a closed socket")
    func mintFails() async {
        let world = SocketWorld()
        world.failMint = true
        let socket = make(world, Heard())

        socket.start()
        await world.settle()

        #expect(world.sockets.isEmpty)
        #expect(world.timers.pending == [1000])
    }

    @Test("a ping nobody answers within the interval gives the connection up (H3.11)")
    func deadSocket() async throws {
        let world = SocketWorld()
        let socket = make(world, Heard())
        socket.start()
        await world.settle()
        let connection = try #require(world.sockets.first)
        connection.onOpen?()

        world.timers.fire(milliseconds: AccountSocket.pingEveryMilliseconds)
        #expect(connection.sent == ["ping"])
        connection.onText?("pong")
        world.timers.fire(milliseconds: AccountSocket.pingEveryMilliseconds)
        #expect(connection.sent == ["ping", "ping"])
        #expect(socket.connected)

        // No answer this time.
        world.timers.fire(milliseconds: AccountSocket.pingEveryMilliseconds)
        #expect(connection.closed)
        #expect(!socket.connected)
        #expect(world.timers.pending == [1000])

        // The dead connection reporting its close later changes nothing.
        connection.onClose?()
        #expect(world.timers.pending == [1000])
    }

    @Test("stopping closes it and nothing is reopened")
    func stops() async throws {
        let world = SocketWorld()
        let heard = Heard()
        let socket = make(world, heard)
        socket.start()
        await world.settle()
        let connection = try #require(world.sockets.first)
        connection.onOpen?()

        socket.stop()
        connection.onClose?()
        connection.onText?(#"{"type":"memberships-changed"}"#)

        #expect(connection.closed)
        #expect(world.timers.pending.isEmpty)
        #expect(heard.signals.isEmpty)
    }
}

@MainActor
@Suite("The socket for an open list (ADR 0009)")
struct ListSocketTests {
    private final class Heard {
        var statuses: [ListSocket.Status] = []
        var changes: [ChangeEnvelope] = []
        var heads: [Int] = []
    }

    private func make(_ world: SocketWorld, _ heard: Heard, cursor: Int = 4) -> ListSocket {
        ListSocket(
            listId: "list 1",
            deviceId: "device-1",
            cursor: { cursor },
            dependencies: world.dependencies,
            timers: world.timers,
            onStatus: { heard.statuses.append($0) },
            onChange: { heard.changes.append($0) },
            onHelloOk: { heard.heads.append($0) }
        )
    }

    @Test("it says hello with this device's cursor, and hello-ok is connected")
    func hello() async throws {
        let world = SocketWorld()
        let heard = Heard()
        let socket = make(world, heard)

        socket.start()
        await world.settle()
        let connection = try #require(world.sockets.first)
        #expect(connection.path == "/lists/list%201/ws")
        connection.onOpen?()

        let hello = try JSONDecoder().decode(ClientHello.self, from: Data(try #require(connection.sent.first).utf8))
        #expect(hello == ClientHello(listId: "list 1", cursor: 4, deviceId: "device-1"))

        connection.onText?(try String(decoding: Fixtures.data("messages/hello-ok.json"), as: UTF8.self))
        #expect(heard.statuses == [.connecting, .connected])
        #expect(heard.heads.count == 1)
    }

    @Test("a pushed change is passed on, and anything else is ignored")
    func change() async throws {
        let world = SocketWorld()
        let heard = Heard()
        let socket = make(world, heard)
        socket.start()
        await world.settle()
        let connection = try #require(world.sockets.first)
        connection.onOpen?()

        connection.onText?(try String(decoding: Fixtures.data("messages/change.json"), as: UTF8.self))
        connection.onText?(try String(decoding: Fixtures.data("messages/ack-duplicate.json"), as: UTF8.self))
        connection.onText?(#"{"type":"presence"}"#)
        connection.onText?("not json")

        #expect(heard.changes.count == 1)
    }

    @Test("a dropped socket is reopened, waiting at most fifteen seconds")
    func reconnects() async throws {
        let world = SocketWorld()
        let heard = Heard()
        let socket = make(world, heard)
        socket.start()
        await world.settle()

        var waits: [Int] = []
        for _ in 0..<6 {
            try #require(world.sockets.last).onClose?()
            waits.append(try #require(world.timers.fire()))
            await world.settle()
        }

        #expect(waits == [1000, 2000, 4000, 8000, 15000, 15000])
        #expect(heard.statuses.first == .connecting)
        #expect(heard.statuses.last == .reconnecting)
    }

    @Test("stopping closes it and nothing is reopened")
    func stops() async throws {
        let world = SocketWorld()
        let socket = make(world, Heard())
        socket.start()
        await world.settle()
        let connection = try #require(world.sockets.first)

        socket.stop()
        connection.onClose?()

        #expect(connection.closed)
        #expect(world.timers.pending.isEmpty)
    }
}

@Suite("Which of Apple's push services a build registers with (ADR 0023)")
struct PushEnvironmentTests {
    /// A provisioning profile as it is on disk: bytes that are not text, then
    /// the property list, then more bytes.
    private func profile(_ entitlement: String?) -> Data {
        var data = Data([0x30, 0x82, 0x1f, 0xff, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7])
        var list = "<?xml version=\"1.0\"?><plist><dict><key>Entitlements</key><dict>"
        list += "<key>application-identifier</key><string>TEAM.za.co.dielys</string>"
        if let entitlement {
            list += "<key>aps-environment</key>\n\t\t<string>\(entitlement)</string>"
        }
        list += "<key>get-task-allow</key><true/></dict></dict></plist>"
        data.append(Data(list.utf8))
        data.append(Data([0xa0, 0x82, 0x0d, 0x4c, 0xff, 0xfe]))
        return data
    }

    @Test("a build with no profile is from TestFlight or the App Store")
    func noProfile() {
        #expect(PushEnvironment.detect(provisioningProfile: nil) == .production)
    }

    @Test("a build signed for development registers with the sandbox")
    func development() {
        #expect(PushEnvironment.detect(provisioningProfile: profile("development")) == .sandbox)
    }

    @Test("anything else is production")
    func production() {
        #expect(PushEnvironment.detect(provisioningProfile: profile("production")) == .production)
        #expect(PushEnvironment.detect(provisioningProfile: profile(nil)) == .production)
        #expect(PushEnvironment.detect(provisioningProfile: Data()) == .production)
        #expect(PushEnvironment.detect(provisioningProfile: Data("<key>aps-environment</key>".utf8)) == .production)
    }
}
