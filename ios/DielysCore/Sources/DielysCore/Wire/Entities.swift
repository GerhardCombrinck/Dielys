// Wire types: the Swift reading of `protocol/src/types.ts`. That file and
// `protocol/PROTOCOL.md` are the contract (F1); this one follows them, and
// `WireFixtureTests` holds it to the same fixtures the other clients parse (F4).
//
// Two rules shape every type here:
//
// - A field the contract types as `T | null` is always written, as an explicit
//   `null` when empty. Swift's synthesised `Encodable` would leave it out, so
//   those types encode by hand.
// - A patch is the opposite: an absent key means "leave alone" (F5.4), so a
//   patch field that is `nil` is left out and never sent as `null`. That gives
//   up sending a deliberate null, exactly as Android's outbound JSON does.

/// The version this client speaks (F2). `protocol/src/version.ts` is the source.
public let protocolVersion = 2

// Bounds enforced at the boundary (F3), from `protocol/src/types.ts`.
public let maxTitleLength = 1000
public let maxPositionLength = 256

public enum EntityType: String, Codable, Sendable {
    case task
    case list
}

/// A task. Named `TaskItem` because `Task` is Swift's own word for a unit of
/// concurrent work; on the wire, and in the other clients, it is `Task`.
public struct TaskItem: Codable, Equatable, Sendable, Identifiable {
    /// Client-generated UUIDv7 (F5.1).
    public var id: String
    public var listId: String
    public var title: String
    public var done: Bool
    public var starred: Bool
    /// Fractional index (F5.5).
    public var position: String
    /// Tombstone (F5.3): ISO 8601, nil when not deleted.
    public var deletedAt: String?
    /// The server's timestamp (F5.9).
    public var updatedAt: String

    public init(
        id: String,
        listId: String,
        title: String,
        done: Bool,
        starred: Bool,
        position: String,
        deletedAt: String?,
        updatedAt: String
    ) {
        self.id = id
        self.listId = listId
        self.title = title
        self.done = done
        self.starred = starred
        self.position = position
        self.deletedAt = deletedAt
        self.updatedAt = updatedAt
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(listId, forKey: .listId)
        try container.encode(title, forKey: .title)
        try container.encode(done, forKey: .done)
        try container.encode(starred, forKey: .starred)
        try container.encode(position, forKey: .position)
        try container.encode(deletedAt, forKey: .deletedAt)
        try container.encode(updatedAt, forKey: .updatedAt)
    }
}

public struct TaskList: Codable, Equatable, Sendable, Identifiable {
    /// Client-generated UUIDv7 (F5.1).
    public var id: String
    public var title: String
    public var backgroundPhotoUrl: String?
    /// Put away for everybody on it (ADR 0014). `false` restores it.
    public var archived: Bool
    public var deletedAt: String?
    public var updatedAt: String

    public init(
        id: String,
        title: String,
        backgroundPhotoUrl: String?,
        archived: Bool,
        deletedAt: String?,
        updatedAt: String
    ) {
        self.id = id
        self.title = title
        self.backgroundPhotoUrl = backgroundPhotoUrl
        self.archived = archived
        self.deletedAt = deletedAt
        self.updatedAt = updatedAt
    }

    enum CodingKeys: String, CodingKey {
        case id, title, backgroundPhotoUrl, archived, deletedAt, updatedAt
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        title = try container.decode(String.self, forKey: .title)
        backgroundPhotoUrl = try container.decodeIfPresent(String.self, forKey: .backgroundPhotoUrl)
        // A change stored before the field existed has none; that is "not archived".
        archived = try container.decodeIfPresent(Bool.self, forKey: .archived) ?? false
        deletedAt = try container.decodeIfPresent(String.self, forKey: .deletedAt)
        updatedAt = try container.decode(String.self, forKey: .updatedAt)
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(title, forKey: .title)
        try container.encode(backgroundPhotoUrl, forKey: .backgroundPhotoUrl)
        try container.encode(archived, forKey: .archived)
        try container.encode(deletedAt, forKey: .deletedAt)
        try container.encode(updatedAt, forKey: .updatedAt)
    }
}

/// One row in a list's changelog. `entityType` on the wire says which entity
/// it carries; here that is the case of `entity`, so the two cannot disagree.
public struct ChangeEnvelope: Codable, Equatable, Sendable {
    public enum Entity: Equatable, Sendable {
        case task(TaskItem)
        case list(TaskList)

        public var id: String {
            switch self {
            case .task(let task): task.id
            case .list(let list): list.id
            }
        }
    }

    public var seq: Int
    public var listId: String
    /// Redelivery of the same key is a no-op (F5.2).
    public var idempotencyKey: String
    public var deviceId: String
    /// The only clock that matters (F5.9).
    public var serverTimestamp: String
    /// Who made the write, as the server authenticated it. Nil on a change
    /// written before the field existed: "unknown", never "somebody else".
    public var authorUserId: String?
    public var entity: Entity

    public var entityType: EntityType {
        switch entity {
        case .task: .task
        case .list: .list
        }
    }

    public init(
        seq: Int,
        listId: String,
        idempotencyKey: String,
        deviceId: String,
        serverTimestamp: String,
        authorUserId: String?,
        entity: Entity
    ) {
        self.seq = seq
        self.listId = listId
        self.idempotencyKey = idempotencyKey
        self.deviceId = deviceId
        self.serverTimestamp = serverTimestamp
        self.authorUserId = authorUserId
        self.entity = entity
    }

    enum CodingKeys: String, CodingKey {
        case seq, listId, entityType, idempotencyKey, deviceId, serverTimestamp, authorUserId, entity
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        seq = try container.decode(Int.self, forKey: .seq)
        listId = try container.decode(String.self, forKey: .listId)
        idempotencyKey = try container.decode(String.self, forKey: .idempotencyKey)
        deviceId = try container.decode(String.self, forKey: .deviceId)
        serverTimestamp = try container.decode(String.self, forKey: .serverTimestamp)
        authorUserId = try container.decodeIfPresent(String.self, forKey: .authorUserId)
        switch try container.decode(EntityType.self, forKey: .entityType) {
        case .task: entity = .task(try container.decode(TaskItem.self, forKey: .entity))
        case .list: entity = .list(try container.decode(TaskList.self, forKey: .entity))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(seq, forKey: .seq)
        try container.encode(listId, forKey: .listId)
        try container.encode(entityType, forKey: .entityType)
        try container.encode(idempotencyKey, forKey: .idempotencyKey)
        try container.encode(deviceId, forKey: .deviceId)
        try container.encode(serverTimestamp, forKey: .serverTimestamp)
        try container.encode(authorUserId, forKey: .authorUserId)
        switch entity {
        case .task(let task): try container.encode(task, forKey: .entity)
        case .list(let list): try container.encode(list, forKey: .entity)
        }
    }
}

/// Only the fields a mutation intends to change (F5.4). Nil means "leave alone".
public struct TaskPatch: Codable, Equatable, Sendable {
    public var title: String?
    public var done: Bool?
    public var starred: Bool?
    public var position: String?
    public var deletedAt: String?

    public init(
        title: String? = nil,
        done: Bool? = nil,
        starred: Bool? = nil,
        position: String? = nil,
        deletedAt: String? = nil
    ) {
        self.title = title
        self.done = done
        self.starred = starred
        self.position = position
        self.deletedAt = deletedAt
    }
}

public struct ListPatch: Codable, Equatable, Sendable {
    public var title: String?
    public var backgroundPhotoUrl: String?
    /// A value rather than a timestamp, so restoring is something a client can send (ADR 0014).
    public var archived: Bool?
    public var deletedAt: String?

    public init(
        title: String? = nil,
        backgroundPhotoUrl: String? = nil,
        archived: Bool? = nil,
        deletedAt: String? = nil
    ) {
        self.title = title
        self.backgroundPhotoUrl = backgroundPhotoUrl
        self.archived = archived
        self.deletedAt = deletedAt
    }
}

/// An edit on its way to the server.
public struct Mutation: Codable, Equatable, Sendable {
    public enum Patch: Equatable, Sendable {
        case task(TaskPatch)
        case list(ListPatch)
    }

    public var protocolVersion: Int
    public var listId: String
    /// Generated once, when the person acted, and resent unchanged on every retry (F5.2).
    public var idempotencyKey: String
    public var deviceId: String
    /// Always client-generated (F5.1). The server never mints an id.
    public var entityId: String
    public var patch: Patch

    public var entityType: EntityType {
        switch patch {
        case .task: .task
        case .list: .list
        }
    }

    public init(
        listId: String,
        idempotencyKey: String,
        deviceId: String,
        entityId: String,
        patch: Patch,
        protocolVersion: Int = DielysCore.protocolVersion
    ) {
        self.protocolVersion = protocolVersion
        self.listId = listId
        self.idempotencyKey = idempotencyKey
        self.deviceId = deviceId
        self.entityId = entityId
        self.patch = patch
    }

    enum CodingKeys: String, CodingKey {
        case type, protocolVersion, listId, entityType, entityId, idempotencyKey, deviceId, patch
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        protocolVersion = try container.decode(Int.self, forKey: .protocolVersion)
        listId = try container.decode(String.self, forKey: .listId)
        idempotencyKey = try container.decode(String.self, forKey: .idempotencyKey)
        deviceId = try container.decode(String.self, forKey: .deviceId)
        entityId = try container.decode(String.self, forKey: .entityId)
        switch try container.decode(EntityType.self, forKey: .entityType) {
        case .task: patch = .task(try container.decode(TaskPatch.self, forKey: .patch))
        case .list: patch = .list(try container.decode(ListPatch.self, forKey: .patch))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode("mutate", forKey: .type)
        try container.encode(protocolVersion, forKey: .protocolVersion)
        try container.encode(listId, forKey: .listId)
        try container.encode(entityType, forKey: .entityType)
        try container.encode(entityId, forKey: .entityId)
        try container.encode(idempotencyKey, forKey: .idempotencyKey)
        try container.encode(deviceId, forKey: .deviceId)
        switch patch {
        case .task(let patch): try container.encode(patch, forKey: .patch)
        case .list(let patch): try container.encode(patch, forKey: .patch)
        }
    }
}
