// One request and one answer, and the thing that carries them. The API client
// talks to `HTTPTransport`, not to the network, so everything it decides (the
// header, the refresh, what an error means) is tested against a fake. The
// app's transport is a few lines over the system's own HTTP stack.
import Foundation

public struct HTTPRequest: Equatable, Sendable {
    public var method: String
    /// From the root, with its query: `/lists/abc/changes?since=4`.
    public var path: String
    public var headers: [String: String]
    public var body: Data?

    public init(method: String, path: String, headers: [String: String] = [:], body: Data? = nil) {
        self.method = method
        self.path = path
        self.headers = headers
        self.body = body
    }
}

public struct HTTPResponse: Equatable, Sendable {
    public var status: Int
    public var body: Data

    public init(status: Int, body: Data = Data()) {
        self.status = status
        self.body = body
    }
}

/// Sends a request and returns whatever the server answered, refusals
/// included. It throws only when no answer came back at all.
public protocol HTTPTransport: Sendable {
    func send(_ request: HTTPRequest) async throws -> HTTPResponse
}

/// A signed-in session. The refresh token is replaced on every use (L1), so
/// this is saved again each time it changes.
public struct AuthTokens: Codable, Equatable, Sendable {
    public var accessToken: String
    public var refreshToken: String
    public var deviceId: String
    public var userId: String

    public init(accessToken: String, refreshToken: String, deviceId: String, userId: String) {
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.deviceId = deviceId
        self.userId = userId
    }
}

/// Where the session survives the app being closed. On a phone that is the
/// keychain. Never a log, and never a file that is backed up in the clear.
public protocol TokenStore: Sendable {
    func load() -> AuthTokens?
    /// Nil forgets the session.
    func save(_ tokens: AuthTokens?)
}

extension String {
    /// For one segment of a path or one value of a query: everything but
    /// letters, digits and `-._~` is escaped.
    var escapedForURL: String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return addingPercentEncoding(withAllowedCharacters: allowed) ?? self
    }
}
