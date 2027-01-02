// The lists: what there is, in the account's order, with the archived ones
// folded away underneath (ADR 0014). Read from the replica, so it is there
// before the network has answered. Everything done here is a local write that
// is sent later, except leaving a list, which only the server can do.
import DielysCore
import DielysDesign
import DielysRuntime
import SwiftUI

struct ListsView: View {
    let model: AppModel
    let session: AppSession

    private enum Naming: Equatable {
        case new
        case rename(String)
    }

    private enum Question {
        case delete(LocalList)
        case leave(LocalList)
        case restore(LocalList)
    }

    private enum Sheet: Identifiable {
        case colour(String)
        case invite(id: String, title: String)
        case members(String)

        var id: String {
            switch self {
            case .colour(let list): "colour:\(list)"
            case .invite(let list, _): "invite:\(list)"
            case .members(let list): "members:\(list)"
            }
        }
    }

    @State private var naming: Naming?
    @State private var name = ""
    @State private var question: Question?
    @State private var sheet: Sheet?
    @State private var problem: String?
    @ScaledMetric private var countWidth: CGFloat = 22

    private var words: Words { model.words }

    var body: some View {
        // Read so this is drawn again whenever the replica is written.
        let _ = model.version
        let all = Ordering.sorted(session.replica.allLists())
        // A list with no content yet is one still on its way, not a deleted one.
        let known = all.filter { $0.list != nil && $0.list?.deletedAt == nil }
        let onTheirWay = all.contains { $0.list == nil }
        let active = known.filter { $0.list?.archived != true }
        let archived = known.filter { $0.list?.archived == true }

        List {
            Section {
                ForEach(active) { row($0) }
                    .onMove { from, to in move(active.map(\.id), from, to) }
                if onTheirWay || (all.isEmpty && !session.replica.hasMemberships) {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text(words.commonLoading)
                    }
                    .listRowBackground(Color.clear)
                } else if known.isEmpty {
                    empty
                }
            } header: {
                // In line with the name above it, not with the rows' text.
                SayingBubble(saying: words.brandSaying)
                    .textCase(nil)
                    .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 12, trailing: 0))
            }

            if !archived.isEmpty {
                // The heading is not a row, so the card under it keeps its corners.
                Section {
                    if model.preferences.archivedOpen {
                        ForEach(archived) { row($0) }
                    }
                } header: {
                    FoldButton(
                        title: words.archivedCount(n: archived.count),
                        isOpen: model.preferences.archivedOpen,
                        label: model.preferences.archivedOpen
                            ? words.cdCollapseArchived : words.cdExpandArchived
                    ) { model.preferences.archivedOpen.toggle() }
                    .textCase(nil)
                    .foregroundStyle(Theme.onBackground)
                }
            }
        }
        .onAppBackground()
        .refreshable { _ = await session.engine.sync() }
        .navigationTitle(words.appName)
        .toolbar { toolbar }
        .safeAreaInset(edge: .bottom) {
            Button {
                name = ""
                naming = .new
            } label: {
                Label(words.newListLabel, systemImage: "plus")
            }
            .buttonStyle(MainButtonStyle())
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
            .background(Theme.background)
        }
        .onChange(of: known.map(\.id), initial: true) { _, ids in
            model.preferences.colourAsTheyArrive(ids)
        }
        // Not while a list is open over this: its bell asks for itself.
        .task(id: model.path.isEmpty && known.contains { !$0.notify.isEmpty }) {
            guard model.path.isEmpty, known.contains(where: { !$0.notify.isEmpty }) else { return }
            await model.askForNotifications()
        }
        .alert(
            naming == .new ? words.newListLabel : words.renameListTitle,
            isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } }),
            presenting: naming
        ) { naming in
            TextField(words.labelName, text: $name)
            Button(words.actionCancel, role: .cancel) {}
            Button(naming == .new ? words.actionCreate : words.actionSave) { save(naming) }
        }
        .alert(
            questionTitle,
            isPresented: Binding(get: { question != nil }, set: { if !$0 { question = nil } }),
            presenting: question,
            actions: answers,
            message: { Text(explanation($0)) }
        )
        .alert(
            problem ?? "",
            isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
        ) { Button(words.actionClose, role: .cancel) {} }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .colour(let id):
                ColourSheet(model: model, listId: id)
            case .invite(let id, let title):
                InviteSheet(model: model, listId: id, listTitle: title)
            case .members(let id):
                MembersSheet(model: model, session: session, listId: id)
            }
        }
    }

    private var empty: some View {
        VStack(spacing: 8) {
            Text(words.emptyListsTitle).font(.headline)
            Text(words.emptyListsSubtitle).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 32)
        .listRowBackground(Color.clear)
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button { model.path.append(.help) } label: {
                Label(words.helpTitle, systemImage: "questionmark.circle")
            }
            Button { model.path.append(.settings) } label: {
                Label(words.settingsTitle, systemImage: "gearshape")
            }
        }
    }

    // MARK: - One list

    private func row(_ list: LocalList) -> some View {
        let open = Ordering.active(session.replica.tasks(in: list.id)).count
        return HStack(spacing: 12) {
            Button { model.path.append(.list(list.id)) } label: {
                HStack(spacing: 12) {
                    Circle()
                        .fill(Theme.list(model.preferences.colour(of: list.id)))
                        .frame(width: 14, height: 14)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title(of: list))
                        if session.replica.isUnclaimed(list.id) {
                            Text(words.notSyncedYet).font(.caption).opacity(0.7)
                        }
                    }
                    Spacer(minLength: 8)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(open > 0 ? "\(open)" : "")

            if list.memberCount > 1 {
                Button { sheet = .members(list.id) } label: {
                    Image(systemName: "person.2.fill")
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(words.cdSharedList)
            }
            // Room for two digits in every row, so the people icons line up.
            Text(open > 0 ? "\(open)" : "")
                .monospacedDigit()
                .opacity(0.7)
                .frame(minWidth: countWidth, alignment: .trailing)
                .contentShape(Rectangle())
                .onTapGesture { model.path.append(.list(list.id)) }
                .accessibilityHidden(true)
            Menu { menu(list) } label: {
                Image(systemName: "ellipsis")
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(words.cdListOptions)
        }
        .frame(minHeight: 40)
        .listRowBackground(Theme.elevated)
    }

    /// Sharing, archiving and deleting are the owner's (L3, ADR 0006, 0014).
    /// Anybody else gets a list off their own phone by leaving it.
    @ViewBuilder private func menu(_ list: LocalList) -> some View {
        let isArchived = list.list?.archived == true
        if !isArchived {
            Button(words.actionRename, systemImage: "pencil") {
                name = title(of: list)
                naming = .rename(list.id)
            }
        }
        Button(words.actionColour, systemImage: "paintpalette") { sheet = .colour(list.id) }
        if list.role == .owner {
            Button(words.actionShare, systemImage: "person.badge.plus") {
                sheet = .invite(id: list.id, title: title(of: list))
            }
            if isArchived {
                Button(words.actionRestore, systemImage: "tray.and.arrow.up") { restore(list) }
            } else {
                Button(words.actionArchive, systemImage: "archivebox") {
                    session.repository.archiveList(list.id)
                }
            }
            Button(words.actionDelete, systemImage: "trash", role: .destructive) {
                question = .delete(list)
            }
        } else {
            Button(
                words.actionLeave, systemImage: "rectangle.portrait.and.arrow.right",
                role: .destructive
            ) { question = .leave(list) }
        }
    }

    private func title(of list: LocalList) -> String {
        list.list?.title ?? words.untitledList
    }

    // MARK: - What a tap does

    private func save(_ naming: Naming) {
        switch naming {
        case .new:
            let id = session.repository.createList(title: name)
            if !id.isEmpty { model.path.append(.list(id)) }
        case .rename(let id):
            session.repository.renameList(id, title: name)
        }
    }

    private func move(_ ids: [String], _ from: IndexSet, _ to: Int) {
        guard let first = from.first,
            let landing = Ordering.landing(in: ids, from: first, to: to)
        else { return }
        do {
            try session.repository.moveList(
                landing.id, after: landing.after, before: landing.before)
        } catch {
            problem = words.commonErrorGeneric
        }
    }

    /// Only asks about the ticks when something is ticked.
    private func restore(_ list: LocalList) {
        if Ordering.done(session.replica.tasks(in: list.id)).isEmpty {
            session.repository.restoreList(list.id, untick: false)
        } else {
            question = .restore(list)
        }
    }

    private func leave(_ list: LocalList) {
        Task {
            do {
                try await model.api.removeMember(session.userId, from: list.id)
                session.engine.request(.sync)
            } catch {
                problem = words.homeErrorLeave
            }
        }
    }

    // MARK: - Questions

    private var questionTitle: String {
        switch question {
        case .delete(let list): words.confirmDeleteListTitle(title: title(of: list))
        case .leave(let list): words.homeLeaveListTitle(title: title(of: list))
        case .restore(let list): words.restoreListTitle(title: title(of: list))
        case nil: ""
        }
    }

    private func explanation(_ question: Question) -> String {
        switch question {
        case .delete(let list):
            list.memberCount > 1 ? words.confirmDeleteSharedBody : words.confirmDeleteListBody
        case .leave: words.confirmLeaveBody
        case .restore: words.restoreListBody
        }
    }

    @ViewBuilder private func answers(_ question: Question) -> some View {
        Button(words.actionCancel, role: .cancel) {}
        switch question {
        case .delete(let list):
            Button(words.actionDelete, role: .destructive) {
                session.repository.deleteList(list.id)
            }
        case .leave(let list):
            Button(words.actionLeave, role: .destructive) { leave(list) }
        case .restore(let list):
            Button(words.actionKeepTicks) {
                session.repository.restoreList(list.id, untick: false)
            }
            Button(words.actionUntickAll) {
                session.repository.restoreList(list.id, untick: true)
            }
        }
    }
}

/// The heading of a section that folds away: Done, and Archived.
struct FoldButton: View {
    let title: String
    let isOpen: Bool
    let label: String
    let toggle: () -> Void

    var body: some View {
        Button { withAnimation { toggle() } } label: {
            HStack {
                Text(title).font(.footnote.weight(.semibold))
                Spacer()
                Image(systemName: "chevron.down")
                    .rotationEffect(.degrees(isOpen ? 180 : 0))
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title). \(label)")
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
}

/// The eight colours. The choice stays on this phone.
private struct ColourSheet: View {
    let model: AppModel
    let listId: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let chosen = model.preferences.colour(of: listId)
        VStack(spacing: 24) {
            Text(model.words.colourListTitle).font(.headline)
            LazyVGrid(columns: Array(repeating: GridItem(), count: 4), spacing: 20) {
                ForEach(0..<ListColours.count, id: \.self) { index in
                    Button {
                        model.preferences.setColour(index, of: listId)
                        dismiss()
                    } label: {
                        Circle()
                            .fill(Theme.list(index))
                            .frame(width: 48, height: 48)
                            .overlay {
                                if index == chosen {
                                    Image(systemName: "checkmark")
                                        .font(.headline)
                                        .foregroundStyle(.white)
                                }
                            }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(model.words.colourOption(n: index + 1))
                    .accessibilityAddTraits(index == chosen ? .isSelected : [])
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .foregroundStyle(Theme.onBackground)
        .presentationDetents([.height(260)])
    }
}
