// The two sheets sharing needs: who a list is shared with, and letting
// somebody new in. Both ask the server each time and keep nothing: a stale
// answer about who can see a list is worse than a moment of "Checking…".
import DielysCore
import DielysDesign
import DielysRuntime
import SwiftUI

struct MembersSheet: View {
    let model: AppModel
    let session: AppSession
    let listId: String
    @Environment(\.dismiss) private var dismiss
    /// Nil until the server has answered.
    @State private var members: [ListMember]?
    @State private var problem: String?
    /// Whoever is being taken off, while the server is asked.
    @State private var working: String?
    @State private var asking: ListMember?

    private var words: Words { model.words }

    var body: some View {
        let iAmOwner = members?.contains { $0.userId == session.userId && $0.role == .owner } ?? false
        NavigationStack {
            List {
                if let problem {
                    Text(problem).foregroundStyle(Theme.error).listRowBackground(Color.clear)
                } else if let members {
                    ForEach(members) { row($0, iAmOwner: iAmOwner).listRowBackground(Theme.elevated) }
                    if members.count <= 1 {
                        Text(words.membersSolo).listRowBackground(Color.clear)
                    }
                } else {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text(words.membersLoading)
                    }
                    .listRowBackground(Color.clear)
                }
            }
            .onAppBackground()
            .navigationTitle(words.membersTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(words.actionClose) { dismiss() }
                }
            }
            .task { await load() }
            .alert(
                isMe(asking)
                    ? words.confirmLeaveTitle : words.confirmRemoveTitle(name: asking?.email ?? ""),
                isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
                presenting: asking
            ) { member in
                Button(words.actionCancel, role: .cancel) {}
                Button(
                    isMe(member) ? words.actionLeave : words.actionRemove, role: .destructive
                ) { remove(member) }
            } message: { member in
                Text(isMe(member) ? words.confirmLeaveBody : words.confirmRemoveBody)
            }
        }
        .foregroundStyle(Theme.onBackground)
        .presentationDetents([.medium, .large])
    }

    private func isMe(_ member: ListMember?) -> Bool {
        member?.userId == session.userId
    }

    /// The owner can take anybody else off; anybody else can take themselves off.
    private func row(_ member: ListMember, iAmOwner: Bool) -> some View {
        let note = [
            member.role == .owner ? words.membersOwner : nil, isMe(member) ? words.membersYou : nil,
        ].compactMap { $0 }.joined(separator: " · ")
        return HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(member.email)
                if !note.isEmpty { Text(note).font(.caption).opacity(0.7) }
            }
            Spacer()
            if working == member.userId {
                ProgressView()
            } else if working == nil, isMe(member) ? member.role != .owner : iAmOwner {
                Button(isMe(member) ? words.actionLeave : words.actionRemove) { asking = member }
                    .buttonStyle(.borderless)
                    .foregroundStyle(Theme.error)
            }
        }
    }

    private func load() async {
        do {
            members = try await model.api.members(of: listId)
            problem = nil
        } catch {
            problem = words.problem(error)
        }
    }

    private func remove(_ member: ListMember) {
        working = member.userId
        Task {
            do {
                try await model.api.removeMember(member.userId, from: listId)
            } catch {
                // A refusal means the list of people changed underneath, so
                // what is true now is shown in its place. No answer is said.
                if (error as? APIError)?.code != "forbidden" {
                    problem = words.problem(error)
                    working = nil
                    return
                }
            }
            session.engine.request(.sync)
            working = nil
            if isMe(member) { dismiss() } else { await load() }
        }
    }
}

struct InviteSheet: View {
    let model: AppModel
    let listId: String
    let listTitle: String
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var busy = false
    @State private var sentTo: String?
    @State private var problem: String?
    @FocusState private var isTyping: Bool

    private var words: Words { model.words }
    private var address: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let sentTo {
                        Label(
                            words.shareSent(email: sentTo, title: listTitle),
                            systemImage: "checkmark.circle.fill")
                    } else {
                        Text(words.shareWhoFor(title: listTitle)).font(.headline)
                        TextField(words.sharingEmailAddressPlaceholder, text: $email)
                            .textContentType(.emailAddress)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($isTyping)
                            .submitLabel(.send)
                            .onSubmit(send)
                            .fieldBox()
                        Text(words.shareNote).font(.callout)
                        if let problem { Text(problem).foregroundStyle(Theme.error) }
                        Button(action: send) {
                            HStack(spacing: 8) {
                                if busy { ProgressView().tint(Theme.onPrimary) }
                                Text(words.sendInvite)
                            }
                        }
                        .buttonStyle(MainButtonStyle())
                        .disabled(busy || address.isEmpty)
                        NavigationLink(words.shareHowItWorks) {
                            HelpView(words: words, opensAt: .sharing)
                        }
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(Theme.background)
            .navigationTitle(words.shareListTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(sentTo == nil ? words.actionCancel : words.actionDone) { dismiss() }
                }
            }
        }
        .foregroundStyle(Theme.onBackground)
        .presentationDetents([.medium, .large])
        .onAppear { isTyping = true }
    }

    private func send() {
        let to = address
        guard !to.isEmpty, !busy else { return }
        busy = true
        problem = nil
        Task {
            do {
                _ = try await model.api.createInvite(listId: listId, email: to, listTitle: listTitle)
                sentTo = to
            } catch {
                problem = words.problem(error)
            }
            busy = false
        }
    }
}
