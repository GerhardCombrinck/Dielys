// Signing in, passwords, invites, the member list and the account's own
// settings. The Swift reading of the rest of `protocol/src/auth.ts`; the
// membership types from the same file are in `Membership.swift`.
//
// A field the contract marks optional (`purpose?`, `password?`) is left out
// when it is nil, which is what Swift does by default, so these types encode
// themselves.
//
// Not here: the two calls that delete an account from a page nobody is signed
// in on (ADR 0007, "From the web"). The app deletes the signed-in account with
// `DELETE /account`, which has no body.

/// The contract's bounds (F3). A screen checks against these before it asks.
public enum AuthLimits {
    public static let maxEmailLength = 320
    /// Held wherever a password is chosen, never at sign-in.
    public static let minPasswordLength = 10
    public static let maxPasswordLength = 1024
    /// Digits in the code mailed beside every sign-in link (ADR 0008).
    public static let magicCodeLength = 6
    public static let minSyncIntervalMinutes = 15
    public static let maxSyncIntervalMinutes = 10_080
    public static let defaultSyncIntervalMinutes = 30
}

/// `POST /auth/login`. A wrong password, a wrong email and no such account
/// all answer `invalid-credentials`, on purpose (L1).
public struct LoginRequest: Codable, Equatable, Sendable {
    public var email: String
    public var password: String
    /// The same device id used to break conflict ties (L1).
    public var deviceId: String

    public init(email: String, password: String, deviceId: String) {
        self.email = email
        self.password = password
        self.deviceId = deviceId
    }
}

/// `POST /auth/refresh`.
public struct RefreshRequest: Codable, Equatable, Sendable {
    public var refreshToken: String
    public var deviceId: String

    public init(refreshToken: String, deviceId: String) {
        self.refreshToken = refreshToken
        self.deviceId = deviceId
    }
}

public struct TokenPair: Codable, Equatable, Sendable {
    public var accessToken: String
    /// Replaces the one that was presented; that one is spent (L1, ADR 0013).
    public var refreshToken: String
    /// Seconds until `accessToken` expires. Not a timestamp (F5.9).
    public var expiresIn: Int
    public var userId: String

    public init(accessToken: String, refreshToken: String, expiresIn: Int, userId: String) {
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.expiresIn = expiresIn
        self.userId = userId
    }
}

/// What the person asking for an email means to do with it (ADR 0019).
public enum MagicLinkPurpose: String, Codable, Sendable {
    case signIn = "sign-in"
    case setPassword = "set-password"
}

/// `POST /auth/magic/request` (ADR 0005). No `purpose` means sign-in.
public struct RequestMagicLinkRequest: Codable, Equatable, Sendable {
    public var email: String
    public var purpose: MagicLinkPurpose?

    public init(email: String, purpose: MagicLinkPurpose? = nil) {
        self.email = email
        self.purpose = purpose
    }
}

public struct RequestMagicLinkResponse: Codable, Equatable, Sendable {
    /// Seconds until the link expires (F5.9).
    public var expiresIn: Int
    /// What `GET /auth/magic/status` is asked about. Never the email.
    public var requestId: String

    public init(expiresIn: Int, requestId: String) {
        self.expiresIn = expiresIn
        self.requestId = requestId
    }
}

/// `GET /auth/magic/status?requestId=…`. False for an id that is wrong,
/// expired or replaced by a resend: never an error.
public struct MagicLinkStatusResponse: Codable, Equatable, Sendable {
    public var delivered: Bool

    public init(delivered: Bool) {
        self.delivered = delivered
    }
}

/// `POST /auth/magic/verify`: the token from the emailed link. With
/// `password`, it also becomes the account's password in the same step.
public struct VerifyMagicLinkRequest: Codable, Equatable, Sendable {
    public var token: String
    public var deviceId: String
    public var password: String?

    public init(token: String, deviceId: String, password: String? = nil) {
        self.token = token
        self.deviceId = deviceId
        self.password = password
    }
}

/// `POST /auth/magic/verify-code` (ADR 0008): the typed code. Spaces and
/// dashes in `code` are ignored by the server.
public struct VerifyMagicCodeRequest: Codable, Equatable, Sendable {
    public var email: String
    public var code: String
    public var deviceId: String
    public var password: String?

    public init(email: String, code: String, deviceId: String, password: String? = nil) {
        self.email = email
        self.code = code
        self.deviceId = deviceId
        self.password = password
    }
}

/// `PUT /auth/password` (ADR 0019). `currentPassword` is needed once the
/// account has one; a wrong one is a 403 `invalid-credentials`, not a 401.
public struct SetPasswordRequest: Codable, Equatable, Sendable {
    public var password: String
    public var currentPassword: String?

    public init(password: String, currentPassword: String? = nil) {
        self.password = password
        self.currentPassword = currentPassword
    }
}

/// `GET /auth/password`. Only ever about the caller's own account.
public struct PasswordStatusResponse: Codable, Equatable, Sendable {
    public var hasPassword: Bool

    public init(hasPassword: Bool) {
        self.hasPassword = hasPassword
    }
}

/// `POST /lists/{listId}/invite`. The server emails the link itself; the
/// title is carried along because the place invites are made cannot read it.
public struct CreateInviteRequest: Codable, Equatable, Sendable {
    public var listId: String
    public var email: String
    public var listTitle: String

    public init(listId: String, email: String, listTitle: String) {
        self.listId = listId
        self.email = email
        self.listTitle = listTitle
    }
}

public struct CreateInviteResponse: Codable, Equatable, Sendable {
    public var expiresIn: Int

    public init(expiresIn: Int) {
        self.expiresIn = expiresIn
    }
}

/// `POST /invites/accept`.
public struct AcceptInviteRequest: Codable, Equatable, Sendable {
    public var inviteToken: String

    public init(inviteToken: String) {
        self.inviteToken = inviteToken
    }
}

public struct AcceptInviteResponse: Codable, Equatable, Sendable {
    public var listId: String
    public var role: MembershipRole
    /// The invite had already been accepted: nothing changed, and not an error (L3).
    public var alreadyMember: Bool

    public init(listId: String, role: MembershipRole, alreadyMember: Bool) {
        self.listId = listId
        self.role = role
        self.alreadyMember = alreadyMember
    }
}

/// One person on a shared list. The email is the only name the system has.
public struct ListMember: Codable, Equatable, Sendable, Identifiable {
    public var userId: String
    public var email: String
    public var role: MembershipRole

    public var id: String { userId }

    public init(userId: String, email: String, role: MembershipRole) {
        self.userId = userId
        self.email = email
        self.role = role
    }
}

/// `GET /lists/{listId}/members`.
public struct ListMembersResponse: Codable, Equatable, Sendable {
    public var members: [ListMember]

    public init(members: [ListMember]) {
        self.members = members
    }
}

/// `DELETE /lists/{listId}/members/{userId}`: the owner removing somebody
/// else, or anybody removing themselves.
public struct RemoveMemberResponse: Codable, Equatable, Sendable {
    public var listId: String
    public var userId: String

    public init(listId: String, userId: String) {
        self.listId = listId
        self.userId = userId
    }
}

/// The account's background-sync choice (ADR 0010), held on the server so
/// either client can change it.
public struct SyncSettings: Codable, Equatable, Sendable {
    public var enabled: Bool
    public var intervalMinutes: Int

    public init(enabled: Bool, intervalMinutes: Int) {
        self.enabled = enabled
        self.intervalMinutes = intervalMinutes
    }
}

/// `PATCH /auth/sync-settings`: whichever field is present is the one changed.
public struct SyncSettingsPatch: Codable, Equatable, Sendable {
    public var enabled: Bool?
    public var intervalMinutes: Int?

    public init(enabled: Bool? = nil, intervalMinutes: Int? = nil) {
        self.enabled = enabled
        self.intervalMinutes = intervalMinutes
    }
}
