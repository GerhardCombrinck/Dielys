// Which of the two halves of the app is showing: signing in, or the lists with
// whatever is open on top of them. The screens are in `Screens/`.
import DielysDesign
import DielysRuntime
import SwiftUI

struct RootView: View {
    let model: AppModel

    private var isStarting: Bool {
        if case .starting = model.state { return true }
        return false
    }

    var body: some View {
        Group {
            switch model.state {
            case .starting:
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .signedOut:
                SignInView(model: model)
            case .signedIn(let session):
                SignedInView(model: model, session: session)
            }
        }
        #if DEBUG
            .task(id: isStarting) { if !isStarting { Demo.screenIsUp() } }
        #endif
        .background(Theme.background.ignoresSafeArea())
        .foregroundStyle(Theme.onBackground)
        .tint(Theme.primary)
    }
}

private struct SignedInView: View {
    @Bindable var model: AppModel
    let session: AppSession

    var body: some View {
        NavigationStack(path: $model.path) {
            ListsView(model: model, session: session)
                .navigationDestination(for: Route.self) { route in
                    switch route {
                    case .list(let id): TaskListView(model: model, session: session, listId: id)
                    case .settings: SettingsView(model: model, session: session)
                    case .help: HelpView(words: model.words)
                    }
                }
        }
    }
}
