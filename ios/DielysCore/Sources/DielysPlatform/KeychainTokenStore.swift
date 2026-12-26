// Where the session and this install's device id are kept: the keychain.
// Never a file, a log or the preferences, any of which can leave the phone in
// a backup (D4).
//
// Apple platforms only. On Linux, where the tests run, this file is empty.
#if canImport(Security)
    import DielysCore
    import Foundation
    import Security

    /// One value in the keychain, under this app's service name.
    struct KeychainItem: Sendable {
        let service: String
        let account: String

        private var query: [String: Any] {
            [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account,
            ]
        }

        func read() -> Data? {
            var query = query
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var found: CFTypeRef?
            guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess else { return nil }
            return found as? Data
        }

        /// Nil removes it.
        func write(_ data: Data?) {
            SecItemDelete(query as CFDictionary)
            guard let data else { return }
            var item = query
            item[kSecValueData as String] = data
            // Readable while the phone is locked, once it has been unlocked
            // since it was switched on: a push that wakes the app in a pocket
            // has to be able to sign its requests. Never copied to another
            // device or into a backup.
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(item as CFDictionary, nil)
        }
    }

    /// The signed-in session (ADR 0013): both tokens, the device and the account.
    public struct KeychainTokenStore: TokenStore {
        private let item: KeychainItem

        public init(service: String = "za.co.dielys") {
            item = KeychainItem(service: service, account: "session")
        }

        public func load() -> AuthTokens? {
            guard let data = item.read() else { return nil }
            return try? JSONDecoder().decode(AuthTokens.self, from: data)
        }

        public func save(_ tokens: AuthTokens?) {
            item.write(tokens.flatMap { try? JSONEncoder().encode($0) })
        }
    }

    /// The id this install signs in with, made once and kept. It outlives a
    /// sign-out: it names the phone, not the person, and the server files a
    /// push token and a session under it.
    public struct DeviceIdentity: Sendable {
        private let item: KeychainItem

        public init(service: String = "za.co.dielys") {
            item = KeychainItem(service: service, account: "device-id")
        }

        public func deviceId() -> String {
            if let data = item.read(), let known = String(data: data, encoding: .utf8), !known.isEmpty {
                return known
            }
            let made = UUID().uuidString.lowercased()
            item.write(Data(made.utf8))
            return made
        }
    }
#endif
