// Every call the app makes to the server goes through here: it attaches the
// access token, exchanges the refresh token once when the server answers 401,
// and otherwise reports what happened to one request. The Swift port of the
// web client's `api/client.ts`.
//
// Queuing and retrying list edits is not done here. That is the outbox's job
// (`SyncEngine`); this layer only says what one request came to.
import Foundation

public actor APIClient {
    private let transport: any HTTPTransport
    private let store: any TokenStore
    private var tokens: AuthTokens?
    private var refreshing: Task<RefreshResult, Never>?
    private var sessionEnded: (@Sendable () -> Void)?

    private enum RefreshResult: Sendable {
        case refreshed
        /// The server answered and did not give a new pair.
        case refused
        /// No answer. The session is as it was.
        case unreachable(any Error)
    }

    public init(transport: any HTTPTransport, store: any TokenStore) {
        self.transport = transport
        self.store = store
        tokens = store.load()
    }

    /// The signed-in session, or nil.
    public var session: AuthTokens? {
        tokens
    }

    /// Called when the server has refused the refresh token for good: the
    /// session is over and the person has to sign in again. Not called for a
    /// rate limit or a network that is down, which leave the session alone.
    public func onSessionEnded(_ handler: @escaping @Sendable () -> Void) {
        sessionEnded = handler
    }

    /// Forgets the session on this device. There is no call to make: the
    /// server's side of it expires on its own.
    public func signOut() {
        tokens = nil
        store.save(nil)
    }

    /// Takes a pair the server just issued as this device's session.
    @discardableResult
    func adopt(_ pair: TokenPair, deviceId: String) -> AuthTokens {
        let next = AuthTokens(
            accessToken: pair.accessToken,
            refreshToken: pair.refreshToken,
            deviceId: deviceId,
            userId: pair.userId
        )
        tokens = next
        store.save(next)
        return next
    }

    // MARK: - Requests

    /// A call that sends nothing and answers JSON.
    func get<Answer: Decodable & Sendable>(
        _ path: String,
        method: String = "GET",
        auth: Bool = true
    ) async throws -> Answer {
        try decode(await perform(method, path, body: nil, auth: auth))
    }

    /// A call that sends JSON and answers JSON.
    func send<Body: Encodable & Sendable, Answer: Decodable & Sendable>(
        _ method: String = "POST",
        _ path: String,
        _ body: Body,
        auth: Bool = true
    ) async throws -> Answer {
        try decode(await perform(method, path, body: JSONEncoder().encode(body), auth: auth))
    }

    /// A call whose answer is not read: a 204, or a body nothing needs.
    func call<Body: Encodable & Sendable>(
        _ method: String = "POST",
        _ path: String,
        _ body: Body,
        auth: Bool = true
    ) async throws {
        _ = try await perform(method, path, body: JSONEncoder().encode(body), auth: auth)
    }

    /// The same, with nothing to send.
    func call(_ method: String, _ path: String, auth: Bool = true) async throws {
        _ = try await perform(method, path, body: nil, auth: auth)
    }

    private func decode<Answer: Decodable>(_ data: Data) throws -> Answer {
        try JSONDecoder().decode(Answer.self, from: data)
    }

    private func perform(_ method: String, _ path: String, body: Data?, auth: Bool) async throws -> Data {
        let used = auth ? tokens?.accessToken : nil
        var response = try await transport.send(Self.request(method, path, body, used))

        if response.status == 401, let spent = used {
            // Another call may have refreshed while this one was in the air.
            // Then there is a newer token to try, and nothing to exchange.
            if tokens?.accessToken == spent {
                switch await refresh() {
                case .refreshed: break
                case .refused: throw Self.error(from: response)
                case .unreachable(let error): throw error
                }
            }
            if let fresh = tokens?.accessToken, fresh != spent {
                response = try await transport.send(Self.request(method, path, body, fresh))
            }
        }
        guard (200..<300).contains(response.status) else { throw Self.error(from: response) }
        return response.body
    }

    private static func request(_ method: String, _ path: String, _ body: Data?, _ token: String?) -> HTTPRequest {
        var headers: [String: String] = [:]
        if body != nil { headers["content-type"] = "application/json" }
        if let token { headers["authorization"] = "Bearer \(token)" }
        return HTTPRequest(method: method, path: path, headers: headers, body: body)
    }

    /// Every refusal carries `{"code": "..."}`. One that does not is `internal`.
    private static func error(from response: HTTPResponse) -> APIError {
        struct Body: Decodable {
            var code: String?
        }
        let code = (try? JSONDecoder().decode(Body.self, from: response.body))?.code
        return APIError(status: response.status, code: code ?? "internal")
    }

    // MARK: - Refresh

    /// Exchanges the refresh token for a new pair (L1).
    ///
    /// A refresh token is single-use. Two calls that each met a 401 must not
    /// both spend it, so they share one exchange. If the answer to an exchange
    /// is lost, the device still holds the spent token and presents it again
    /// next time; the server answers that again and does not treat it as
    /// theft (ADR 0013).
    private func refresh() async -> RefreshResult {
        if let refreshing { return await refreshing.value }
        // Not a child of the call that needed it: a screen going away must
        // not cancel an exchange the server has already answered.
        let exchange = Task { await self.exchange() }
        refreshing = exchange
        let result = await exchange.value
        refreshing = nil
        return result
    }

    private func exchange() async -> RefreshResult {
        guard let current = tokens else { return .refused }
        let body = RefreshRequest(refreshToken: current.refreshToken, deviceId: current.deviceId)
        let response: HTTPResponse
        do {
            response = try await transport.send(
                Self.request("POST", "/auth/refresh", try JSONEncoder().encode(body), nil)
            )
        } catch {
            return .unreachable(error)
        }
        // Signed out, or signed in as somebody else, while the answer was on its way.
        guard tokens?.refreshToken == current.refreshToken else { return .refused }

        guard (200..<300).contains(response.status) else {
            // Only a 401 means the session is over. A rate limit or a server
            // error must not throw away a refresh token that is still good.
            if response.status == 401 {
                tokens = nil
                store.save(nil)
                sessionEnded?()
            }
            return .refused
        }
        guard let pair = try? JSONDecoder().decode(TokenPair.self, from: response.body) else {
            return .unreachable(APIError(status: response.status, code: "internal"))
        }
        adopt(pair, deviceId: current.deviceId)
        return .refreshed
    }
}
