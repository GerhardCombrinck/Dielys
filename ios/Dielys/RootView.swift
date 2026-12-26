// A placeholder, not the app's screens: enough to prove on a phone that the
// package signs in, syncs, stores and shows the generated colours and words.
// The real screens are the next step (docs/adr/0022, docs/PARITY.md) and
// replace this file.
import DielysCore
import DielysDesign
import DielysRuntime
import SwiftUI

extension Color {
    /// The app's own colour type, from the generated palette.
    init(_ colour: RGBA) {
        self.init(.sRGB, red: colour.red, green: colour.green, blue: colour.blue, opacity: colour.alpha)
    }
}

struct RootView: View {
    let model: AppModel
    @Environment(\.colorScheme) private var scheme

    private var roles: Roles { scheme == .dark ? .dark : .light }

    var body: some View {
        ZStack {
            Color(roles.background).ignoresSafeArea()
            switch model.state {
            case .starting:
                ProgressView()
            case .signedOut:
                SignInPlaceholder(model: model, roles: roles)
            case .signedIn(let session):
                ListsPlaceholder(model: model, session: session, roles: roles)
            }
        }
        .foregroundStyle(Color(roles.onBackground))
        .tint(Color(roles.primary))
    }
}

private struct SignInPlaceholder: View {
    let model: AppModel
    let roles: Roles
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var failed = false

    var body: some View {
        VStack(spacing: 16) {
            Text(model.words.appName).font(.largeTitle.bold())
            Text(model.words.brandSaying).font(.callout)
            TextField(model.words.labelEmail, text: $email)
                .textContentType(.username)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .textFieldStyle(.roundedBorder)
            SecureField(model.words.passwordLabel, text: $password)
                .textContentType(.password)
                .textFieldStyle(.roundedBorder)
            if failed {
                Text(model.words.signinErrorPassword).foregroundStyle(Color(roles.error))
            }
            Button(model.words.signinSignIn) {
                busy = true
                failed = false
                Task {
                    do {
                        try await model.signIn(email: email, password: password)
                    } catch {
                        failed = true
                    }
                    busy = false
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(busy || email.isEmpty || password.isEmpty)
        }
        .padding(24)
    }
}

private struct ListsPlaceholder: View {
    let model: AppModel
    let session: AppSession
    let roles: Roles

    var body: some View {
        // Read so this view is drawn again whenever the replica is written.
        let _ = model.version
        let lists = Ordering.sorted(session.replica.allLists())
            .filter { $0.list?.deletedAt == nil && $0.list?.archived != true }

        VStack(alignment: .leading, spacing: 12) {
            Text(model.words.appName).font(.title.bold())
            List(lists) { list in
                let open = session.replica.tasks(in: list.id).filter { $0.deletedAt == nil && !$0.done }
                HStack {
                    Text(list.list?.title ?? model.words.untitledList)
                    Spacer()
                    Text("\(open.count)").monospacedDigit()
                }
            }
            .scrollContentBackground(.hidden)
            Button(model.words.settingsSignOut) {
                Task { await model.signOut() }
            }
        }
        .padding(16)
    }
}
