// The app's entry point. There is very little here on purpose: what the app
// does is in the `DielysCore` package, and this file only starts it and tells
// it when the app comes to the front and when it leaves.
import SwiftUI

@main
struct DielysApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView(model: delegate.model)
        }
        .onChange(of: scenePhase) { _, phase in
            delegate.model.setOnScreen(phase == .active)
            if phase == .background { delegate.scheduleRefresh() }
            #if DEBUG
                if phase == .background, Demo.screen == "news" { delegate.rehearsePush() }
            #endif
        }
    }
}
