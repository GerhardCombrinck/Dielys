// Settings: what this phone does, and the account. The background sync
// setting is not here, because nothing on this phone acts on it yet: the
// system decides when a background refresh runs.
import DielysCore
import DielysDesign
import DielysPlatform
import DielysRuntime
import SwiftUI
import UIKit

struct SettingsView: View {
    @Bindable var model: AppModel
    let session: AppSession
    @State private var isAsking = false
    @State private var isDeleting = false
    @State private var problem: String?
    /// Nil until the system has said.
    @State private var permission: SystemNotificationPoster.Permission?
    @Environment(\.scenePhase) private var scenePhase

    private static let privacyPolicy = URL(string: "https://dielys.com/privacy")!

    private var words: Words { model.words }

    var body: some View {
        // Read so the sync line is drawn again whenever the replica is written.
        let _ = model.version
        @Bindable var preferences = model.preferences
        Form {
            Section(words.settingsAccount) {
                LabeledContent(
                    words.labelEmail, value: preferences.email ?? words.settingsEmailUnknown)
                NavigationLink(words.settingsPassword) { PasswordView(model: model) }
                Text(syncStatus)
                    .foregroundStyle(
                        session.replica.stuckCount > 0 ? Theme.error : Theme.onBackground)
            }
            .listRowBackground(Theme.elevated)

            Section(words.settingsNewItemsGoTo) {
                Picker(words.settingsNewItemsGoTo, selection: $preferences.newItemsOnTop) {
                    Text(words.settingsTop).tag(true)
                    Text(words.settingsBottom).tag(false)
                }
                .pickerStyle(.segmented)
            }
            .listRowBackground(Theme.elevated)

            Section {
                Toggle(
                    words.settingsNotifications,
                    isOn: Binding(get: { notifies }, set: { setNotifies($0) }))
            } footer: {
                Text(notificationsHint)
            }
            .listRowBackground(Theme.elevated)

            Section {
                Toggle(words.settingsTickSound, isOn: $preferences.tickSound)
                Picker(words.settingsLanguage, selection: $preferences.language) {
                    Text(words.settingsLanguageSystemDefault).tag(Language?.none)
                    // Each in its own language, so it can be found by whoever
                    // cannot read the other.
                    Text(verbatim: "Afrikaans").tag(Language?.some(.af))
                    Text(verbatim: "English").tag(Language?.some(.en))
                }
            }
            .listRowBackground(Theme.elevated)

            Section {
                Link(words.settingsPrivacyPolicy, destination: Self.privacyPolicy)
                Button(words.settingsSignOut) { Task { await model.signOut() } }
            }
            .listRowBackground(Theme.elevated)

            Section {
                Button(role: .destructive) { isAsking = true } label: {
                    HStack(spacing: 8) {
                        if isDeleting { ProgressView() }
                        Text(
                            isDeleting ? words.settingsDeletingAccount : words.settingsDeleteAccount)
                    }
                    .foregroundStyle(Theme.error)
                }
                if let problem { Text(problem).foregroundStyle(Theme.error) }
            } footer: {
                // Not translated: a report is only useful if it names the build.
                Text(verbatim: Self.version)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 16)
            }
            .listRowBackground(Theme.elevated)
        }
        .onAppBackground()
        .disabled(isDeleting)
        .navigationTitle(words.settingsTitle)
        .navigationBarTitleDisplayMode(.inline)
        // Again on every return: it may have been changed in the phone's settings.
        .task(id: scenePhase) { permission = await model.poster.permission() }
        .alert(words.confirmDeleteAccountTitle, isPresented: $isAsking) {
            Button(words.actionCancel, role: .cancel) {}
            Button(words.actionDeleteAccount, role: .destructive, action: deleteAccount)
        } message: {
            Text(words.confirmDeleteAccountBody)
        }
    }

    private var syncStatus: String {
        let stuck = session.replica.stuckCount
        if stuck > 0 { return words.syncStuckDetail(stuck) }
        let waiting = session.replica.pendingCount
        return waiting > 0 ? words.syncPendingDetail(waiting) : words.syncUpToDate
    }

    private static let version: String = {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "v\(version) (\(build))"
    }()

    private var notifies: Bool {
        model.preferences.notifications && permission == .allowed
    }

    private var notificationsHint: String {
        if permission == .refused { return words.settingsNotificationsBlockedHint }
        return notifies ? words.settingsNotificationsHint : words.settingsNotificationsOffHint
    }

    /// The switch is the app's own, so it works both ways. Only where the system
    /// itself says no does it take the person to where that is changed.
    private func setNotifies(_ on: Bool) {
        model.preferences.notifications = on
        guard on else { return }
        Task {
            if permission == .notAsked { _ = await model.poster.requestPermission() }
            if permission == .refused,
                let settings = URL(string: UIApplication.openNotificationSettingsURLString)
            {
                await UIApplication.shared.open(settings)
            }
            permission = await model.poster.permission()
        }
    }

    private func deleteAccount() {
        isDeleting = true
        problem = nil
        Task {
            do {
                try await model.deleteAccount()
            } catch let refusal as APIError {
                problem = words.errorDeleteAccountFailed(code: refusal.code)
            } catch {
                problem = words.settingsDeleteAccountNetworkError
            }
            isDeleting = false
        }
    }
}

/// Setting a first password, or changing the one there is (ADR 0019). Changing
/// one asks for the current one; whoever has forgotten it is sent to the
/// sign-in screen, which proves the inbox instead.
private struct PasswordView: View {
    let model: AppModel
    /// Nil until the server has said.
    @State private var hasPassword: Bool?
    @State private var loadFailed = false
    @State private var current = ""
    @State private var next = ""
    @State private var busy = false
    @State private var saved = false
    @State private var problem: String?

    private var words: Words { model.words }

    var body: some View {
        Form {
            Section {
                if loadFailed {
                    Text(words.settingsPasswordLoadError).foregroundStyle(Theme.error)
                } else if let hasPassword {
                    Text(hasPassword ? words.settingsPasswordSet : words.settingsPasswordNone)
                } else {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text(words.commonLoading)
                    }
                }
                if saved { Label(words.settingsPasswordSaved, systemImage: "checkmark") }
            }
            .listRowBackground(Theme.elevated)

            if let hasPassword {
                Section {
                    if hasPassword {
                        SecureField(words.passwordCurrent, text: $current)
                            .textContentType(.password)
                    }
                    SecureField(words.passwordNew, text: $next).textContentType(.newPassword)
                    if let problem { Text(problem).foregroundStyle(Theme.error) }
                    Button(words.settingsSavePassword) { save(hasPassword) }
                        .disabled(busy || next.isEmpty || (hasPassword && current.isEmpty))
                } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(words.passwordHint(n: AuthLimits.minPasswordLength))
                        if hasPassword { Text(words.settingsPasswordForgot) }
                    }
                }
                .listRowBackground(Theme.elevated)
            }
        }
        .onAppBackground()
        .navigationTitle(words.settingsPassword)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do {
                hasPassword = try await model.api.passwordStatus().hasPassword
            } catch {
                loadFailed = true
            }
        }
    }

    private func save(_ hadPassword: Bool) {
        if let wrong = words.passwordProblem(next) {
            problem = wrong
            return
        }
        busy = true
        problem = nil
        saved = false
        Task {
            do {
                try await model.api.setPassword(next, currentPassword: hadPassword ? current : nil)
                model.preferences.signInMethod = .password
                hasPassword = true
                saved = true
                current = ""
                next = ""
            } catch {
                problem =
                    (error as? APIError)?.code == "invalid-credentials"
                    ? words.settingsPasswordCurrentWrong : words.problem(error)
            }
            busy = false
        }
    }
}
