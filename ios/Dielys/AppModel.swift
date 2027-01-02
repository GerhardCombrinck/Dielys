// Who is signed in on this phone, and the one `AppSession` that goes with
// them. The screens read this; nothing else in the app holds a session.
//
// Everything that decides anything is in the package (`DielysRuntime`). This
// file is where the package meets the phone: it picks the real network, the
// real keychain, the real notification centre and the real file.
import DielysCore
import DielysDesign
import DielysPlatform
import DielysRuntime
import DielysStore
import Foundation
import Observation

/// A screen on top of the lists.
enum Route: Hashable {
    case list(String)
    case settings
    case help
}

@MainActor
@Observable
final class AppModel {
    enum State {
        /// Reading the keychain. Shorter than a frame, but not nothing.
        case starting
        case signedOut
        case signedIn(AppSession)
    }

    private(set) var state = State.starting
    /// Changes on every write to the replica: what a screen watches to read again.
    private(set) var version = 0
    /// The screens open on top of the lists. Here and not in a view, because a
    /// tapped notification opens one too.
    var path: [Route] = []
    /// What the phone was last told its push token is, kept so it can be sent
    /// once somebody is signed in.
    private var deviceToken: [UInt8]?
    private var stopWatching: (@MainActor () -> Void)?
    private var onScreen = false
    private var starting: Task<Void, Never>?

    let baseURL: URL
    let api: APIClient
    let deviceId: String
    let preferences = Preferences()
    let poster: SystemNotificationPoster
    private let timers = TaskTimers()

    /// The words in the language chosen in Settings, or else the phone's:
    /// Afrikaans where that comes first, English everywhere else.
    var words: Words {
        if let chosen = preferences.language { return Words(chosen) }
        let preferred = Locale.preferredLanguages.first ?? "en"
        return Words(preferred.hasPrefix("af") ? .af : .en)
    }

    init() {
        poster = SystemNotificationPoster { [preferences] in preferences.notifications }
        let configured = Bundle.main.object(forInfoDictionaryKey: "DielysAPIBaseURL") as? String
        // A build with no server address is a broken build, and says so at once.
        guard let configured, let url = URL(string: configured), url.host != nil else {
            fatalError("DielysAPIBaseURL is missing from Info.plist")
        }
        baseURL = url
        #if DEBUG
            if Demo.isOn {
                api = APIClient(transport: Demo.Server(), store: Demo.Session())
                deviceId = Demo.deviceId
                return
            }
        #endif
        api = APIClient(transport: URLSessionTransport(baseURL: url), store: KeychainTokenStore())
        deviceId = DeviceIdentity().deviceId()
    }

    /// Called when the app starts, in the front or in the background. A push
    /// that arrives while it is still starting waits for the same start.
    func start() async {
        if starting == nil {
            starting = Task { await self.load() }
        }
        await starting?.value
    }

    private func load() async {
        // The server can end a session at any time: a sign-out everywhere, or
        // a refresh token it no longer accepts.
        await api.onSessionEnded { [weak self] in
            Task { @MainActor in self?.sessionEnded() }
        }
        if let tokens = await api.session {
            open(tokens)
        } else {
            state = .signedOut
        }
    }

    func signIn(email: String, password: String) async throws {
        let tokens = try await api.signIn(email: email, password: password, deviceId: deviceId)
        preferences.email = email
        preferences.signInMethod = .password
        open(tokens)
    }

    /// Mails a link and a code. Answers what to ask about its delivery.
    func requestCode(email: String, purpose: MagicLinkPurpose) async throws -> String {
        try await api.requestMagicLink(email: email, purpose: purpose).requestId
    }

    /// Signing in with the typed code. With `password`, that becomes the
    /// account's password in the same step (ADR 0019).
    func signIn(email: String, code: String, password: String?) async throws {
        let tokens = try await api.signIn(
            email: email, code: code, deviceId: deviceId, password: password)
        preferences.email = email
        preferences.signInMethod = password == nil ? .email : .password
        open(tokens)
    }

    /// Signing out on purpose: nothing of the account stays on the phone.
    func signOut() async {
        close(erase: true)
        preferences.forgetAccount()
        await api.signOut()
        state = .signedOut
    }

    /// Deleting the account (ADR 0007). The server erases it first; only when
    /// it has said so is the phone's copy erased, so a failure leaves
    /// everything as it was and the person can try again.
    func deleteAccount() async throws {
        try await api.deleteAccount()
        close(erase: true)
        preferences.forgetAccount()
        state = .signedOut
    }

    /// The app came to the front, or left it.
    func setOnScreen(_ visible: Bool) {
        onScreen = visible
        guard case .signedIn(let session) = state else { return }
        if visible { session.becameActive() } else { session.enteredBackground() }
    }

    /// Woken in the background by a push or by the system. True when the sync
    /// brought or sent something.
    func wake() async -> Bool {
        if case .starting = state { await start() }
        guard case .signedIn(let session) = state else { return false }
        return await session.wake()
    }

    /// A list's notifications were turned on with another phone, so nobody has
    /// asked on this one (ADR 0012).
    func askForNotifications() async {
        #if DEBUG
            if Demo.isOn && Demo.screen != "news" { return }
        #endif
        if preferences.notifications, await poster.permission() == .notAsked { _ = await poster.requestPermission() }
    }

    /// The system handed over this install's push token.
    func registerForPush(deviceToken: [UInt8]) {
        self.deviceToken = deviceToken
        sendPushToken()
    }

    /// A notification was tapped: its list is being opened.
    func opened(listId: String) {
        guard case .signedIn(let session) = state else { return }
        session.opened(listId: listId)
        path = [.list(listId)]
    }

    private func open(_ tokens: AuthTokens) {
        close(erase: false)
        do {
            let session = try AppSession(
                tokens: tokens,
                store: Self.openStore(),
                environment: AppSession.Environment(
                    api: api,
                    openSocket: URLSessionSocket.opener(baseURL: baseURL),
                    timers: { [timers] in timers },
                    poster: { [poster] in poster },
                    words: { [weak self] in self?.words ?? Words(.en) },
                    now: { Int64(Date().timeIntervalSince1970 * 1000) }
                )
            )
            #if DEBUG
                if Demo.isOn {
                    session.replica.load(Demo.data)
                    path = Demo.path
                }
            #endif
            stopWatching = session.replica.subscribe { [weak self] in self?.version += 1 }
            state = .signedIn(session)
            if onScreen { session.becameActive() }
            sendPushToken()
        } catch {
            // The stored data could not be read. Signed out is the one state
            // from which the person can do something about it.
            state = .signedOut
        }
    }

    private func close(erase: Bool) {
        stopWatching?()
        stopWatching = nil
        path = []
        if case .signedIn(let session) = state { session.close(erase: erase) }
    }

    /// The server ended the session. What is on the phone is kept, unsent
    /// edits included: the same person signing in again carries on, and
    /// anybody else signing in gets an empty database (`SQLiteStore.load`).
    private func sessionEnded() {
        close(erase: false)
        state = .signedOut
    }

    private func sendPushToken() {
        guard let deviceToken, case .signedIn(let session) = state else { return }
        Task {
            await session.registerForPush(
                deviceToken: deviceToken, environment: PushEnvironment.current())
        }
    }

    /// The database file, or nil to carry on in memory when it cannot be
    /// opened. Readable while the phone is locked, once it has been unlocked
    /// since it was switched on, because a push wakes the app in a pocket.
    private static func openStore() -> SQLiteStore? {
        #if DEBUG
            if Demo.isOn { return nil }
        #endif
        let files = FileManager.default
        guard
            let folder = try? files.url(
                for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        else { return nil }
        let file = folder.appendingPathComponent("dielys.sqlite")
        guard let store = try? SQLiteStore(path: file.path) else { return nil }
        for name in ["dielys.sqlite", "dielys.sqlite-wal", "dielys.sqlite-shm"] {
            try? files.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                ofItemAtPath: folder.appendingPathComponent(name).path)
        }
        return store
    }
}
