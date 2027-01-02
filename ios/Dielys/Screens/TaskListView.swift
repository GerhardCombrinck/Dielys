// One list. Read from the replica, with a live channel to the server for as
// long as it is on screen (ADR 0009), so what somebody else ticks moves here
// while you look at it. Everything done here is a local write that is sent
// later (F5.7).
//
// An archived list opens to be read: nothing on it changes until it is
// restored (ADR 0014). That is this screen's rule; the repository has none.
import DielysCore
import DielysDesign
import DielysRuntime
import SwiftUI

struct TaskListView: View {
    let model: AppModel
    let session: AppSession
    let listId: String

    /// What the live channel depends on. A list made a moment ago is not on
    /// the server until its claim has been sent, and asking before then is
    /// refused; off screen there is nobody to be live for.
    private struct Watch: Equatable {
        var claimed: Bool
        var onScreen: Bool
    }

    private enum Focus: Hashable {
        case adding
        case item(String)
    }

    private enum Sheet: Identifiable {
        case notify
        case move(String)

        var id: String {
            switch self {
            case .notify: "notify"
            case .move(let task): task
            }
        }
    }

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss
    @State private var pulled = false
    @State private var newItem = ""
    @State private var editing: String?
    @State private var draft = ""
    @State private var renaming = false
    @State private var name = ""
    @State private var sheet: Sheet?
    @State private var problem: String?
    @FocusState private var focus: Focus?

    private var words: Words { model.words }

    var body: some View {
        // Read so this is drawn again whenever the replica is written.
        let _ = model.version
        let local = session.replica.list(listId)
        let tasks = session.replica.tasks(in: listId)
        let active = Ordering.active(tasks)
        let done = Ordering.done(tasks)
        let claimed = !session.replica.isUnclaimed(listId)
        let loaded = pulled || local?.list != nil || session.replica.hasCursor(listId) || !claimed
        let readOnly = local?.list?.archived == true
        let gone = local?.list?.deletedAt != nil || (local == nil && session.replica.hasMemberships)
        let colour = Theme.list(model.preferences.colour(of: listId))

        List {
            if !loaded {
                ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
            } else if active.isEmpty && done.isEmpty {
                empty(readOnly)
            }

            Section {
                ForEach(active) { task in
                    row(task, colour: colour, readOnly: readOnly)
                        .moveDisabled(readOnly || editing != nil)
                }
                .onMove { from, to in move(active.map(\.id), from, to) }
            }

            if !done.isEmpty {
                let isOpen = model.preferences.isDoneOpen(listId)
                Section {
                    FoldButton(
                        title: words.doneCount(n: done.count), isOpen: isOpen,
                        label: isOpen ? words.cdCollapseDone : words.cdExpandDone
                    ) { model.preferences.toggleDone(listId) }
                    if isOpen {
                        ForEach(done) { doneRow($0, colour: colour, readOnly: readOnly) }
                    }
                }
            }
        }
        .onAppBackground()
        .scrollDismissesKeyboard(.interactively)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar(local, colour: colour, readOnly: readOnly) }
        .safeAreaInset(edge: .bottom) {
            if readOnly {
                Text(words.archivedReadOnly)
                    .font(.callout)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(16)
                    .background(Theme.background)
            } else {
                addBar
            }
        }
        .task(id: Watch(claimed: claimed, onScreen: scenePhase == .active)) {
            if scenePhase == .active { session.opened(listId: listId) }
            if claimed && scenePhase == .active { await stayLive() }
        }
        .onChange(of: gone, initial: true) { _, gone in if gone { dismiss() } }
        .onChange(of: focus) { old, _ in
            if case .item(let id) = old, editing == id { saveEdit() }
        }
        .alert(words.renameListTitle, isPresented: $renaming) {
            TextField(words.labelName, text: $name)
            Button(words.actionCancel, role: .cancel) {}
            Button(words.actionSave) { session.repository.renameList(listId, title: name) }
        }
        .alert(
            problem ?? "",
            isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
        ) { Button(words.actionClose, role: .cancel) {} }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .notify:
                NotifySheet(model: model, session: session, listId: listId)
            case .move(let taskId):
                MoveSheet(model: model, session: session, taskId: taskId, from: listId)
            }
        }
    }

    /// Opens the socket, catches up, and holds the socket open until the
    /// screen goes, which cancels the task this runs in.
    private func stayLive() async {
        let socket = session.listSocket(for: listId) { _ in }
        socket.start()
        defer { socket.stop() }
        _ = await session.engine.catchUp(listId)
        pulled = true
        while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
    }

    // MARK: - Around the items

    private func empty(_ readOnly: Bool) -> some View {
        VStack(spacing: 8) {
            Text(words.emptyListTitle).font(.headline)
            if !readOnly { Text(words.emptyListSubtitle).multilineTextAlignment(.center) }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 32)
        .listRowBackground(Color.clear)
    }

    @ToolbarContentBuilder
    private func toolbar(_ local: LocalList?, colour: Color, readOnly: Bool) -> some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Button {
                name = local?.list?.title ?? ""
                renaming = true
            } label: {
                HStack(spacing: 8) {
                    Circle().fill(colour).frame(width: 12, height: 12)
                    Text(local?.list?.title ?? words.untitledList).font(.headline).lineLimit(1)
                }
            }
            .buttonStyle(.plain)
            .disabled(readOnly || local?.list == nil)
            .accessibilityHint(words.listRenameTitle)
        }
        if (local?.memberCount ?? 1) > 1 {
            ToolbarItem(placement: .topBarTrailing) {
                Button { sheet = .notify } label: {
                    Image(systemName: local?.notify.isEmpty == false ? "bell.fill" : "bell")
                }
                .accessibilityLabel(words.cdNotifications)
            }
        }
    }

    private var addBar: some View {
        let isReady = !newItem.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return HStack(spacing: 10) {
            TextField(words.addItemPlaceholder, text: $newItem)
                .focused($focus, equals: .adding)
                .submitLabel(.done)
                .onSubmit(add)
                .fieldBox()
            Button(action: add) {
                // The logo is what "add to this list" looks like, as on Android.
                Image(.logoGlyph)
                    .resizable()
                    .frame(width: 21, height: 27)
                    .foregroundStyle(.white)
                    .frame(width: 50, height: 50)
                    .background(
                        isReady ? Theme.logoBox : Theme.onBackground.opacity(0.15), in: Circle())
            }
            .buttonStyle(.plain)
            .disabled(!isReady)
            .accessibilityLabel(words.listAddItem)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(Theme.background)
    }

    // MARK: - One item

    private func row(_ task: TaskItem, colour: Color, readOnly: Bool) -> some View {
        HStack(spacing: 10) {
            Button { tick(task) } label: {
                Image(systemName: "square")
                    .font(.title2)
                    .foregroundStyle(colour)
                    .frame(width: 32, height: 36)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(words.listMarkDone(title: task.title))

            if editing == task.id {
                TextField(words.editItemPlaceholder, text: $draft)
                    .focused($focus, equals: .item(task.id))
                    .submitLabel(.done)
                    .onSubmit(saveEdit)
                    // Focus asked for before the field exists is lost.
                    .onAppear { focus = .item(task.id) }
            } else {
                Button { edit(task) } label: {
                    Text(task.title)
                        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(words.actionEdit)
            }

            Button { attempt { try session.repository.setStarred(task.id, starred: !task.starred) } } label: {
                Image(systemName: task.starred ? "star.fill" : "star")
                    .foregroundStyle(task.starred ? colour : Theme.onBackground.opacity(0.4))
                    .frame(width: 32, height: 36)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(task.starred ? words.cdUnstar : words.cdStar)

            if !readOnly {
                Menu {
                    Button(words.actionEdit, systemImage: "pencil") { edit(task) }
                    Button(words.actionMoveTo, systemImage: "arrow.right.square") {
                        sheet = .move(task.id)
                    }
                    Button(words.actionDelete, systemImage: "trash", role: .destructive) {
                        session.repository.deleteTask(task.id)
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .rotationEffect(.degrees(90))
                        .frame(width: 28, height: 36)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(words.cdTaskOptions)
            }
        }
        .disabled(readOnly)
        .listRowBackground(Theme.elevated)
        .swipeActions {
            if !readOnly {
                Button(words.actionDelete, systemImage: "trash", role: .destructive) {
                    session.repository.deleteTask(task.id)
                }
                .tint(Theme.error)
            }
        }
    }

    private func doneRow(_ task: TaskItem, colour: Color, readOnly: Bool) -> some View {
        HStack(spacing: 10) {
            Button { attempt { try session.repository.setDone(task.id, done: false) } } label: {
                Image(systemName: "checkmark.square.fill")
                    .font(.title2)
                    .foregroundStyle(colour)
                    .frame(width: 32, height: 36)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .disabled(readOnly)
            .accessibilityLabel(words.listMarkNotDone(title: task.title))
            Text(task.title).strikethrough().opacity(0.6)
            Spacer(minLength: 0)
        }
        .listRowBackground(Color.clear)
    }

    // MARK: - What a tap does

    private func add() {
        let title = newItem
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        attempt {
            try session.repository.addTask(
                to: listId, title: title, atTop: model.preferences.newItemsOnTop)
            newItem = ""
        }
        // The next thing is usually typed straight after.
        focus = .adding
    }

    private func tick(_ task: TaskItem) {
        if model.preferences.tickSound { TickChime.play() }
        attempt { try session.repository.setDone(task.id, done: true) }
    }

    private func edit(_ task: TaskItem) {
        if editing != nil { saveEdit() }
        draft = task.title
        editing = task.id
    }

    /// An empty draft changes nothing, like Cancel.
    private func saveEdit() {
        guard let id = editing else { return }
        editing = nil
        session.repository.renameTask(id, title: draft)
    }

    private func move(_ ids: [String], _ from: IndexSet, _ to: Int) {
        guard let first = from.first,
            let landing = Ordering.landing(in: ids, from: first, to: to)
        else { return }
        attempt {
            try session.repository.moveTask(
                landing.id, after: landing.after, before: landing.before)
        }
    }

    private func attempt(_ work: () throws -> Void) {
        do { try withAnimation { try work() } } catch { problem = words.commonErrorGeneric }
    }
}

/// Which list an item goes to (ADR 0015). One tap moves it; there is nothing
/// to confirm, since it is not lost, only somewhere else.
private struct MoveSheet: View {
    let model: AppModel
    let session: AppSession
    let taskId: String
    let from: String
    @Environment(\.dismiss) private var dismiss
    @State private var failed = false

    var body: some View {
        let targets = Ordering.sorted(session.replica.allLists()).filter {
            $0.id != from && $0.list != nil && $0.list?.deletedAt == nil
                && $0.list?.archived != true
        }
        NavigationStack {
            List {
                if targets.isEmpty {
                    Text(model.words.moveToNone).listRowBackground(Color.clear)
                }
                if failed {
                    Text(model.words.commonErrorGeneric).foregroundStyle(Theme.error)
                }
                ForEach(targets) { target in
                    Button { move(to: target.id) } label: {
                        HStack(spacing: 12) {
                            Circle()
                                .fill(Theme.list(model.preferences.colour(of: target.id)))
                                .frame(width: 14, height: 14)
                            Text(target.list?.title ?? model.words.untitledList)
                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(Theme.elevated)
                }
            }
            .onAppBackground()
            .navigationTitle(model.words.moveToTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(model.words.actionCancel) { dismiss() }
                }
            }
        }
        .foregroundStyle(Theme.onBackground)
        .presentationDetents([.medium, .large])
    }

    private func move(to listId: String) {
        do {
            try session.repository.moveTask(
                taskId, toList: listId, atTop: model.preferences.newItemsOnTop)
            dismiss()
        } catch {
            failed = true
        }
    }
}

/// Which changes somebody else makes should show as a notification (ADR 0012).
/// Off until chosen, and the first choice is when the phone asks to allow them.
private struct NotifySheet: View {
    let model: AppModel
    let session: AppSession
    let listId: String
    @Environment(\.dismiss) private var dismiss
    @State private var chosen: Set<NotifyEvent>
    @State private var blocked = false

    init(model: AppModel, session: AppSession, listId: String) {
        self.model = model
        self.session = session
        self.listId = listId
        _chosen = State(initialValue: Set(session.replica.list(listId)?.notify ?? []))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(NotifyEvent.allCases, id: \.self) { event in
                        Toggle(
                            name(event),
                            isOn: Binding(
                                get: { chosen.contains(event) },
                                set: { if $0 { chosen.insert(event) } else { chosen.remove(event) } }
                            ))
                    }
                } header: {
                    // Too long for a title between two buttons.
                    Text(model.words.notifyDialogTitle)
                        .font(.headline)
                        .textCase(nil)
                        .foregroundStyle(Theme.onBackground)
                } footer: {
                    if blocked { Text(model.words.notifyBlocked).foregroundStyle(Theme.error) }
                }
                .listRowBackground(Theme.elevated)
            }
            .onAppBackground()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(model.words.actionCancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.words.actionSave, action: save)
                }
            }
        }
        .foregroundStyle(Theme.onBackground)
        .presentationDetents([.medium, .large])
    }

    private func name(_ event: NotifyEvent) -> String {
        switch event {
        case .added: model.words.notifyEventAdded
        case .checked: model.words.notifyEventChecked
        case .deleted: model.words.notifyEventDeleted
        case .updated: model.words.notifyEventUpdated
        }
    }

    /// The choice belongs to the account, so it is saved even when this phone
    /// will not show any; then the sheet stays to say so.
    private func save() {
        session.repository.setNotify(
            listId, events: NotifyEvent.allCases.filter { chosen.contains($0) })
        if chosen.isEmpty {
            dismiss()
            return
        }
        // Whoever asks to be told about a list wants this phone to say it.
        model.preferences.notifications = true
        Task {
            if await model.poster.requestPermission() { dismiss() } else { blocked = true }
        }
    }
}
