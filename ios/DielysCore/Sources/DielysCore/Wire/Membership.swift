// The account's own half of a list: which lists it is on, in what order, and
// what it wants to be told about. The Swift reading of the membership types in
// `protocol/src/auth.ts`, and of the account signals in `protocol/src/signal.ts`.
//
// Sign-in, invites and the member list are in the same contract file and are
// not here yet: they come with the screens that use them.

public enum MembershipRole: String, Codable, Sendable {
    case owner
    case member
}

/// A kind of change somebody else made on a shared list (ADR 0012).
public enum NotifyEvent: String, Codable, Sendable, CaseIterable {
    // In the order a settings screen lists them.
    case added
    case checked
    case deleted
    case updated
}

public struct Membership: Codable, Equatable, Sendable {
    public var listId: String
    public var role: MembershipRole
    /// Where the list sits in this member's own order (F5.5). Nil until they have ordered anything.
    public var position: String?
    /// How many people are on the list, this account included.
    public var memberCount: Int
    /// The list's newest seq, or nil when the server has none recorded (ADR 0017).
    public var maxSeq: Int?
    public var notify: [NotifyEvent]

    public init(
        listId: String,
        role: MembershipRole,
        position: String?,
        memberCount: Int,
        maxSeq: Int?,
        notify: [NotifyEvent]
    ) {
        self.listId = listId
        self.role = role
        self.position = position
        self.memberCount = memberCount
        self.maxSeq = maxSeq
        self.notify = notify
    }

    enum CodingKeys: String, CodingKey {
        case listId, role, position, memberCount, maxSeq, notify
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        listId = try container.decode(String.self, forKey: .listId)
        role = try container.decode(MembershipRole.self, forKey: .role)
        position = try container.decodeIfPresent(String.self, forKey: .position)
        memberCount = try container.decode(Int.self, forKey: .memberCount)
        maxSeq = try container.decodeIfPresent(Int.self, forKey: .maxSeq)
        // An older server sends none, and a newer one may send a kind this
        // build does not know: that one is dropped, not the whole membership (F2).
        let named = try container.decodeIfPresent([String].self, forKey: .notify) ?? []
        notify = named.compactMap(NotifyEvent.init(rawValue:))
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(listId, forKey: .listId)
        try container.encode(role, forKey: .role)
        try container.encode(position, forKey: .position)
        try container.encode(memberCount, forKey: .memberCount)
        try container.encode(maxSeq, forKey: .maxSeq)
        try container.encode(notify, forKey: .notify)
    }
}

public struct MembershipsResponse: Codable, Equatable, Sendable {
    public var memberships: [Membership]

    public init(memberships: [Membership]) {
        self.memberships = memberships
    }
}

/// `POST /auth/memberships/position`. This account's own order, not a list mutation.
public struct SetListPositionRequest: Codable, Equatable, Sendable {
    public var listId: String
    public var position: String

    public init(listId: String, position: String) {
        self.listId = listId
        self.position = position
    }
}

/// `POST /auth/memberships/notify`. The whole new set; empty turns notifications off.
public struct SetListNotifyRequest: Codable, Equatable, Sendable {
    public var listId: String
    public var events: [NotifyEvent]

    public init(listId: String, events: [NotifyEvent]) {
        self.listId = listId
        self.events = events
    }
}

/// A short-lived, single-use ticket for opening a socket.
public struct WsTicketResponse: Codable, Equatable, Sendable {
    public var ticket: String
    /// Seconds until it expires. Not a timestamp (F5.9).
    public var expiresIn: Int

    public init(ticket: String, expiresIn: Int) {
        self.ticket = ticket
        self.expiresIn = expiresIn
    }
}

/// What the account socket sends (ADR 0017): a hint to sync, never content.
public enum AccountSignal: Codable, Equatable, Sendable {
    /// A list this account is on has a change at `seq`.
    case listChanged(listId: String, seq: Int)
    /// What `/auth/memberships` answers has changed. Ask again.
    case membershipsChanged
    /// A kind of signal this build does not know: a plain hint to sync (F2).
    case unknown(type: String)

    public static let listChangedType = "list-changed"
    public static let membershipsChangedType = "memberships-changed"

    enum CodingKeys: String, CodingKey {
        case type, listId, seq
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case Self.listChangedType:
            self = .listChanged(
                listId: try container.decode(String.self, forKey: .listId),
                seq: try container.decode(Int.self, forKey: .seq)
            )
        case Self.membershipsChangedType:
            self = .membershipsChanged
        default:
            self = .unknown(type: type)
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .listChanged(let listId, let seq):
            try container.encode(Self.listChangedType, forKey: .type)
            try container.encode(listId, forKey: .listId)
            try container.encode(seq, forKey: .seq)
        case .membershipsChanged:
            try container.encode(Self.membershipsChangedType, forKey: .type)
        case .unknown(let type):
            try container.encode(type, forKey: .type)
        }
    }
}
