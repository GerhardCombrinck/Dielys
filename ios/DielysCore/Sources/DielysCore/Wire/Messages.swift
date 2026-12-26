// Whole messages: what goes over the list socket and what the sync routes
// answer. The Swift reading of the second half of `protocol/src/types.ts`.
//
// Every message carries a `type`. Here it is a stored property with the one
// value it may have, so the synthesised coding reads and writes it and a
// fixture round-trips without a line of hand-written JSON.

public struct ClientHello: Codable, Equatable, Sendable {
    public var type = "hello"
    public var protocolVersion: Int
    public var listId: String
    /// The last seq this client has applied for this list.
    public var cursor: Int
    public var deviceId: String

    public init(
        listId: String,
        cursor: Int,
        deviceId: String,
        protocolVersion: Int = DielysCore.protocolVersion
    ) {
        self.protocolVersion = protocolVersion
        self.listId = listId
        self.cursor = cursor
        self.deviceId = deviceId
    }
}

public struct ServerHelloOk: Codable, Equatable, Sendable {
    public var type = "hello-ok"
    public var protocolVersion: Int
    public var listId: String
    /// Lets the client see it is behind without waiting for a push.
    public var maxSeq: Int

    public init(protocolVersion: Int, listId: String, maxSeq: Int) {
        self.protocolVersion = protocolVersion
        self.listId = listId
        self.maxSeq = maxSeq
    }
}

public struct ServerHelloError: Codable, Equatable, Sendable {
    public var type = "hello-error"
    /// A string, not an enum: a code this build has never heard of must still
    /// decode, so the app can say "something went wrong" instead of crashing (F2).
    public var code: String

    public init(code: String) {
        self.code = code
    }
}

public struct CatchUpRequest: Codable, Equatable, Sendable {
    public var type = "catch-up"
    public var listId: String
    public var since: Int

    public init(listId: String, since: Int) {
        self.listId = listId
        self.since = since
    }
}

public struct CatchUpResponse: Codable, Equatable, Sendable {
    public var type = "catch-up-response"
    public var listId: String
    public var since: Int
    public var changes: [ChangeEnvelope]
    public var maxSeq: Int
    /// More changes exist past this page: pull again from the last seq received.
    public var truncated: Bool

    public init(listId: String, since: Int, changes: [ChangeEnvelope], maxSeq: Int, truncated: Bool) {
        self.listId = listId
        self.since = since
        self.changes = changes
        self.maxSeq = maxSeq
        self.truncated = truncated
    }
}

/// A change pushed over the socket as it happens. The latency path, not the correctness path.
public struct ChangeMessage: Codable, Equatable, Sendable {
    public var type = "change"
    public var change: ChangeEnvelope

    public init(change: ChangeEnvelope) {
        self.change = change
    }
}

/// The result of a mutation. On a resent idempotency key this carries the
/// original change, not a new one, with `duplicate` set (F5.2, H3.10).
public struct MutationAck: Codable, Equatable, Sendable {
    public var type = "ack"
    public var idempotencyKey: String
    public var change: ChangeEnvelope
    public var duplicate: Bool

    public init(idempotencyKey: String, change: ChangeEnvelope, duplicate: Bool) {
        self.idempotencyKey = idempotencyKey
        self.change = change
        self.duplicate = duplicate
    }
}

/// A rejected message. The client decides the wording from `code` (D4).
public struct ServerError: Codable, Equatable, Sendable {
    public var type = "error"
    public var code: String
    /// The mutation this concerns, or nil for an error not tied to one.
    public var idempotencyKey: String?

    public init(code: String, idempotencyKey: String?) {
        self.code = code
        self.idempotencyKey = idempotencyKey
    }

    enum CodingKeys: String, CodingKey {
        case type, code, idempotencyKey
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(type, forKey: .type)
        try container.encode(code, forKey: .code)
        try container.encode(idempotencyKey, forKey: .idempotencyKey)
    }
}

/// Everything the server sends on a list socket, told apart by `type`.
public enum ServerMessage: Decodable, Equatable, Sendable {
    case helloOk(ServerHelloOk)
    case helloError(ServerHelloError)
    case change(ChangeMessage)
    case ack(MutationAck)
    case catchUpResponse(CatchUpResponse)
    case error(ServerError)
    /// A kind of message this build does not know. Ignored, never an error (F2).
    case unknown(type: String)

    private enum TypeKey: String, CodingKey {
        case type
    }

    public init(from decoder: any Decoder) throws {
        let type = try decoder.container(keyedBy: TypeKey.self).decode(String.self, forKey: .type)
        switch type {
        case "hello-ok": self = .helloOk(try ServerHelloOk(from: decoder))
        case "hello-error": self = .helloError(try ServerHelloError(from: decoder))
        case "change": self = .change(try ChangeMessage(from: decoder))
        case "ack": self = .ack(try MutationAck(from: decoder))
        case "catch-up-response": self = .catchUpResponse(try CatchUpResponse(from: decoder))
        case "error": self = .error(try ServerError(from: decoder))
        default: self = .unknown(type: type)
        }
    }
}
