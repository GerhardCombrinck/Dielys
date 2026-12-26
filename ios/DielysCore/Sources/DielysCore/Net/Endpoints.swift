// The server's routes, one function each. The paths, methods and bodies are
// the ones the web client's `api/auth.ts`, `lists.ts` and `sharing.ts` use;
// `PROTOCOL.md` is where they are specified.

// MARK: - Signing in

extension APIClient {
    /// `POST /auth/magic/request`: mails a link and a code (ADR 0005, 0008).
    /// `purpose` is only sent when it is not the default.
    public func requestMagicLink(
        email: String,
        purpose: MagicLinkPurpose = .signIn
    ) async throws -> RequestMagicLinkResponse {
        let body = RequestMagicLinkRequest(email: email, purpose: purpose == .signIn ? nil : purpose)
        return try await send("POST", "/auth/magic/request", body, auth: false)
    }

    /// Whether the email has been handed to the person's mail server yet.
    public func magicLinkStatus(requestId: String) async throws -> MagicLinkStatusResponse {
        try await get("/auth/magic/status?requestId=\(requestId.escapedForURL)", auth: false)
    }

    /// Signs in with the typed code. With `password`, that also becomes the
    /// account's password in the same step (ADR 0019).
    @discardableResult
    public func signIn(
        email: String,
        code: String,
        deviceId: String,
        password: String? = nil
    ) async throws -> AuthTokens {
        let body = VerifyMagicCodeRequest(email: email, code: code, deviceId: deviceId, password: password)
        let pair: TokenPair = try await send("POST", "/auth/magic/verify-code", body, auth: false)
        return adopt(pair, deviceId: deviceId)
    }

    /// Signs in with the token from a tapped link.
    @discardableResult
    public func signIn(linkToken: String, deviceId: String, password: String? = nil) async throws -> AuthTokens {
        let body = VerifyMagicLinkRequest(token: linkToken, deviceId: deviceId, password: password)
        let pair: TokenPair = try await send("POST", "/auth/magic/verify", body, auth: false)
        return adopt(pair, deviceId: deviceId)
    }

    /// `POST /auth/login`. A wrong password, a wrong email and no such
    /// account all answer `invalid-credentials`.
    @discardableResult
    public func signIn(email: String, password: String, deviceId: String) async throws -> AuthTokens {
        let body = LoginRequest(email: email, password: password, deviceId: deviceId)
        let pair: TokenPair = try await send("POST", "/auth/login", body, auth: false)
        return adopt(pair, deviceId: deviceId)
    }
}

// MARK: - The account

extension APIClient {
    public func passwordStatus() async throws -> PasswordStatusResponse {
        try await get("/auth/password")
    }

    /// `PUT /auth/password`. A wrong `currentPassword` is a 403
    /// `invalid-credentials`, which does not end the session.
    public func setPassword(_ password: String, currentPassword: String? = nil) async throws {
        try await call("PUT", "/auth/password", SetPasswordRequest(password: password, currentPassword: currentPassword))
    }

    public func syncSettings() async throws -> SyncSettings {
        try await get("/auth/sync-settings")
    }

    public func patchSyncSettings(_ patch: SyncSettingsPatch) async throws -> SyncSettings {
        try await send("PATCH", "/auth/sync-settings", patch)
    }

    /// A single-use ticket for opening a socket (ADR 0009).
    public func mintSocketTicket() async throws -> String {
        let answer: WsTicketResponse = try await get("/auth/ws-ticket", method: "POST")
        return answer.ticket
    }

    /// `DELETE /account` (ADR 0007): erases the signed-in account, then
    /// forgets the session here. The access token says whose.
    public func deleteAccount() async throws {
        try await call("DELETE", "/account")
        signOut()
    }

    /// `POST /devices/token`: where Apple should send this device's wake
    /// push (ADR 0023). The device is the one the access token names.
    public func registerPushToken(_ request: RegisterDeviceRequest) async throws {
        try await call("POST", "/devices/token", request)
    }
}

// MARK: - Sharing

extension APIClient {
    public func createInvite(listId: String, email: String, listTitle: String) async throws -> CreateInviteResponse {
        let body = CreateInviteRequest(listId: listId, email: email, listTitle: listTitle)
        return try await send("POST", "/lists/\(listId.escapedForURL)/invite", body)
    }

    public func members(of listId: String) async throws -> [ListMember] {
        let answer: ListMembersResponse = try await get("/lists/\(listId.escapedForURL)/members")
        return answer.members
    }

    /// The owner removing somebody else, or anybody removing themselves.
    public func removeMember(_ userId: String, from listId: String) async throws {
        try await call("DELETE", "/lists/\(listId.escapedForURL)/members/\(userId.escapedForURL)")
    }

    /// A 401 here can mean the invite token is bad, not the session. The
    /// client cannot tell, so it spends one refresh on it like any other 401.
    public func acceptInvite(token: String) async throws -> AcceptInviteResponse {
        try await send("POST", "/invites/accept", AcceptInviteRequest(inviteToken: token))
    }
}

// MARK: - Sync

extension APIClient: SyncAPI {
    public func memberships() async throws -> [Membership] {
        let answer: MembershipsResponse = try await get("/auth/memberships")
        return answer.memberships
    }

    public func changes(listId: String, since: Int) async throws -> CatchUpResponse {
        try await get("/lists/\(listId.escapedForURL)/changes?since=\(since)")
    }

    /// A refused mutation is a thrown `APIError`, like any other refusal.
    public func mutate(listId: String, mutation: Mutation) async throws -> MutationAck {
        try await send("POST", "/lists/\(listId.escapedForURL)/mutate", mutation)
    }

    /// Claims a list id made on this device, as its owner (F5.1).
    public func claim(listId: String) async throws {
        try await call("POST", "/lists/\(listId.escapedForURL)")
    }

    public func setListPosition(_ request: SetListPositionRequest) async throws {
        try await call("POST", "/auth/memberships/position", request)
    }

    public func setListNotify(_ request: SetListNotifyRequest) async throws {
        try await call("POST", "/auth/memberships/notify", request)
    }
}
