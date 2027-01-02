// Signing in, the web client's two ways (`SignInPage.tsx`, ADR 0005/0008/0019):
//
// - By email: an address, then "check your email" with a field for the code on
//   the same screen. Tapping the emailed link opens the website for now; this
//   app is not tied to that address yet.
// - With a password, for somebody who has one, or choosing one, which is the
//   email way again with the password carried along.
//
// Both are always offered. The server is never asked which one an address
// uses, because the answer would say whether the address has an account.
import DielysCore
import DielysDesign
import SwiftUI

struct SignInView: View {
    let model: AppModel

    private enum Field { case email, password, code }

    private struct Sent {
        var requestId: String
        var at: Date
        /// The password the code will save, or nil for an ordinary sign-in.
        var password: String?
        var delivered = false
    }

    private static let resendAfter: TimeInterval = 60
    private static let askEverySeconds = 10
    private static let askAtMost = 18

    @State private var method: Preferences.SignInMethod
    @State private var choosing = false
    @State private var email: String
    @State private var password = ""
    @State private var code = ""
    @State private var sent: Sent?
    @State private var busy = false
    @State private var problem: String?
    @FocusState private var focus: Field?

    private var words: Words { model.words }
    private var address: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }

    init(model: AppModel) {
        self.model = model
        _method = State(initialValue: model.preferences.signInMethod)
        _email = State(initialValue: model.preferences.email ?? "")
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                VStack(spacing: 6) {
                    Image(.logo)
                        .resizable()
                        .frame(width: 64, height: 64)
                        .padding(.bottom, 14)
                        .accessibilityHidden(true)
                    Text(words.appName).font(.largeTitle.bold())
                    Text(words.brandTagline)
                        .font(.footnote.weight(.semibold))
                        .kerning(1.5)
                        .foregroundStyle(Theme.secondary)
                }
                .padding(.top, 24)
                .padding(.bottom, 12)

                if let sent { checkEmail(sent) } else { first }
            }
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
            .onTapGesture { focus = nil }
        }
        .scrollDismissesKeyboard(.interactively)
        // The number pad has no key to send with and covers the button, so
        // while it is up the button sits on top of it.
        .safeAreaInset(edge: .bottom) {
            if let sent, focus == .code {
                codeButton(sent)
                    .padding(.horizontal, 24)
                    .padding(.vertical, 8)
                    .background(Theme.background)
            }
        }
        .background(Theme.background)
        .disabled(busy)
    }

    // MARK: - The address, and perhaps a password

    @ViewBuilder private var first: some View {
        Picker(words.signinMethodLabel, selection: $method) {
            Text(words.signinMethodEmail).tag(Preferences.SignInMethod.email)
            Text(words.signinMethodPassword).tag(Preferences.SignInMethod.password)
        }
        .pickerStyle(.segmented)
        .onChange(of: method) {
            choosing = false
            problem = nil
        }

        if choosing { Text(words.signinChooseTitle).font(.title3.bold()) }
        Text(intro).multilineTextAlignment(.center)

        TextField(words.labelEmail, text: $email)
            .textContentType(.username)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($focus, equals: .email)
            .submitLabel(method == .email ? .go : .next)
            .onSubmit { if method == .email { submitFirst() } else { focus = .password } }
            .fieldBox()

        if method == .password {
            VStack(alignment: .leading, spacing: 6) {
                SecureField(choosing ? words.passwordNew : words.passwordLabel, text: $password)
                    .textContentType(choosing ? .newPassword : .password)
                    .focused($focus, equals: .password)
                    .submitLabel(.go)
                    .onSubmit(submitFirst)
                    .fieldBox()
                if choosing {
                    Text(words.passwordHint(n: AuthLimits.minPasswordLength)).font(.footnote)
                }
            }
        }

        problemText

        Button(action: submitFirst) { buttonLabel(firstLabel) }
            .buttonStyle(MainButtonStyle())
            .disabled(address.isEmpty || (method == .password && password.isEmpty))

        if method == .password {
            if choosing {
                Button(words.signinHaveAPassword) { choose(false) }
            } else {
                Button(words.signinForgotPassword) { choose(true) }
                Button(words.signinCreatePassword) { choose(true) }
            }
        }
    }

    private var intro: String {
        switch (method, choosing) {
        case (.email, _): words.authIntro
        case (.password, true): words.signinChooseIntro
        case (.password, false): words.signinPasswordIntro
        }
    }

    private var firstLabel: String {
        switch (method, choosing) {
        case (.email, _): busy ? words.authSending : words.authEmailMeALink
        case (.password, true): busy ? words.authSending : words.signinChooseSubmit
        case (.password, false): busy ? words.signinSigningIn : words.signinSignIn
        }
    }

    /// What was typed stays: somebody who tried a password that is not set yet
    /// should not have to type it again to choose it.
    private func choose(_ next: Bool) {
        choosing = next
        problem = nil
    }

    private func submitFirst() {
        guard !address.isEmpty, !busy else { return }
        if method == .email {
            send(password: nil)
        } else if choosing {
            if let wrong = words.passwordProblem(password) {
                problem = wrong
            } else {
                send(password: password)
            }
        } else if !password.isEmpty {
            run { try await model.signIn(email: address, password: password) }
        }
    }

    private func send(password: String?) {
        run {
            let requestId = try await model.requestCode(
                email: address, purpose: password == nil ? .signIn : .setPassword)
            code = ""
            sent = Sent(requestId: requestId, at: .now, password: password)
        }
    }

    // MARK: - Check your email

    @ViewBuilder private func checkEmail(_ sent: Sent) -> some View {
        Text(words.authCheckEmailTitle).font(.title3.bold())
        Text(sentText(sent)).multilineTextAlignment(.center)
        if sent.delivered {
            Image(systemName: "envelope.badge.fill")
                .font(.title)
                .foregroundStyle(Theme.secondary)
                .accessibilityHidden(true)
        }

        Divider()

        Text(sent.password == nil ? words.authCodePrompt : words.signinCodeHintForPassword)
            .font(.callout)
            .multilineTextAlignment(.center)
        TextField(words.labelCode, text: $code)
            .keyboardType(.numberPad)
            .textContentType(.oneTimeCode)
            .font(.title2.monospacedDigit())
            .multilineTextAlignment(.center)
            .focused($focus, equals: .code)
            .fieldBox()
            .onChange(of: code) { code = code.filter { $0.isASCII && $0.isNumber } }

        problemText

        if focus != .code { codeButton(sent) }

        if !sent.delivered {
            TimelineView(.periodic(from: sent.at, by: 1)) { context in
                let left = Self.resendAfter - context.date.timeIntervalSince(sent.at)
                Button(
                    left > 0
                        ? words.authResendCooldown(s: Int(left.rounded(.up))) : words.authResendLink
                ) { send(password: sent.password) }
                .disabled(left > 0)
            }
        }
        Button(words.authUseDifferentEmail) {
            self.sent = nil
            code = ""
            problem = nil
        }
        .task(id: sent.requestId) { await watchDelivery(of: sent.requestId) }
    }

    private func codeButton(_ sent: Sent) -> some View {
        Button(action: submitCode) {
            buttonLabel(
                busy
                    ? words.signinSigningIn
                    : sent.password == nil
                        ? words.authSignInWithCode : words.signinSavePasswordWithCode)
        }
        .buttonStyle(MainButtonStyle())
        // Six digits as a rule; the account an app reviewer uses has a longer one.
        .disabled(code.count < 6)
    }

    private func sentText(_ sent: Sent) -> String {
        if sent.password != nil { return words.signinSentForPassword(email: address) }
        return sent.delivered
            ? words.authDeliveredMessage(email: address) : words.authSentMessage(email: address)
    }

    /// Asks now and then whether the email has been handed over, and stops when
    /// it has, when it has asked often enough, or when the screen goes.
    private func watchDelivery(of requestId: String) async {
        for _ in 0..<Self.askAtMost {
            do { try await Task.sleep(for: .seconds(Self.askEverySeconds)) } catch { return }
            guard sent?.requestId == requestId else { return }
            if let answer = try? await model.api.magicLinkStatus(requestId: requestId),
                answer.delivered
            {
                if sent?.requestId == requestId { sent?.delivered = true }
                return
            }
        }
    }

    private func submitCode() {
        guard let sent, code.count >= 6, !busy else { return }
        run { try await model.signIn(email: address, code: code, password: sent.password) }
    }

    // MARK: - Shared

    @ViewBuilder private var problemText: some View {
        if let problem {
            Text(problem)
                .foregroundStyle(Theme.error)
                .multilineTextAlignment(.center)
        }
    }

    private func buttonLabel(_ text: String) -> some View {
        HStack(spacing: 8) {
            if busy { ProgressView().tint(Theme.onPrimary) }
            Text(text)
        }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        focus = nil
        busy = true
        problem = nil
        Task {
            do { try await work() } catch { problem = words.problem(error) }
            busy = false
        }
    }
}
