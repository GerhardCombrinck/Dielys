// Small choices that belong to this phone and not to a list: where a new item
// goes, the tick sound, the language, each list's colour, which folds are open.
// The counterpart of the web client's `uiPrefs.ts` and `accentStore.ts`. Never
// synced. The session is not here; it is in the keychain (D4).
import DielysCore
import DielysDesign
import Foundation
import Observation

@MainActor
@Observable
final class Preferences {
    enum SignInMethod: String {
        case email
        case password
    }

    private enum Key {
        static let newItemsOnTop = "newItemsOnTop"
        static let tickSound = "tickSound"
        static let notifications = "notifications"
        static let language = "language"
        static let signInMethod = "signInMethod"
        static let email = "email"
        static let colours = "listColours"
        static let openDone = "openDone"
        static let archivedOpen = "archivedOpen"
    }

    @ObservationIgnored private let defaults: UserDefaults

    var newItemsOnTop: Bool { didSet { defaults.set(newItemsOnTop, forKey: Key.newItemsOnTop) } }
    var tickSound: Bool { didSet { defaults.set(tickSound, forKey: Key.tickSound) } }
    /// This phone's own switch in Settings, on top of what the system allows.
    var notifications: Bool { didSet { defaults.set(notifications, forKey: Key.notifications) } }
    /// Nil follows the phone.
    var language: Language? { didSet { defaults.set(language?.rawValue, forKey: Key.language) } }
    /// The way this phone signed in last, which is the one offered first.
    var signInMethod: SignInMethod {
        didSet { defaults.set(signInMethod.rawValue, forKey: Key.signInMethod) }
    }
    /// The address that was typed to sign in. The server never sends it back.
    var email: String? { didSet { defaults.set(email, forKey: Key.email) } }
    private(set) var colours: [String: Int] {
        didSet { defaults.set(colours, forKey: Key.colours) }
    }
    /// The lists whose Done section is open.
    private var openDone: Set<String> {
        didSet { defaults.set(Array(openDone), forKey: Key.openDone) }
    }
    var archivedOpen: Bool { didSet { defaults.set(archivedOpen, forKey: Key.archivedOpen) } }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        newItemsOnTop = defaults.object(forKey: Key.newItemsOnTop) as? Bool ?? true
        tickSound = defaults.object(forKey: Key.tickSound) as? Bool ?? true
        notifications = defaults.object(forKey: Key.notifications) as? Bool ?? true
        language = defaults.string(forKey: Key.language).flatMap(Language.init(rawValue:))
        signInMethod =
            defaults.string(forKey: Key.signInMethod).flatMap(SignInMethod.init(rawValue:)) ?? .email
        email = defaults.string(forKey: Key.email)
        colours = defaults.dictionary(forKey: Key.colours) as? [String: Int] ?? [:]
        openDone = Set(defaults.stringArray(forKey: Key.openDone) ?? [])
        archivedOpen = defaults.bool(forKey: Key.archivedOpen)
    }

    func colour(of listId: String) -> Int {
        colours[listId] ?? ListColours.hashed(listId)
    }

    func setColour(_ colour: Int, of listId: String) {
        colours[listId] = colour
    }

    /// Gives a colour to every list that has none. Writes nothing when all do.
    func colourAsTheyArrive(_ listIds: [String]) {
        let next = ListColours.assign(to: listIds, given: colours)
        if next != colours { colours = next }
    }

    func isDoneOpen(_ listId: String) -> Bool {
        openDone.contains(listId)
    }

    func toggleDone(_ listId: String) {
        if openDone.remove(listId) == nil { openDone.insert(listId) }
    }

    /// Signing out on purpose: what was about the account goes with it. What
    /// was about the phone (the language, the sound) stays.
    func forgetAccount() {
        email = nil
        colours = [:]
        openDone = []
        archivedOpen = false
    }
}
