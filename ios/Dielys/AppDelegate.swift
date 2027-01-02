// What only an app delegate is told: the push token, a push that arrived, a
// notification that was tapped, and the system's own background schedule.
// Each is passed straight to `AppModel`; nothing is decided here.
@preconcurrency import BackgroundTasks
import DielysCore
import DielysPlatform
import UIKit
@preconcurrency import UserNotifications

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// Must match `BGTaskSchedulerPermittedIdentifiers` in Config/Info.plist.
    static let refreshTask = "za.co.dielys.refresh"
    /// How long the system is asked to leave between background refreshes. It
    /// decides for itself, and is usually less eager than this.
    static let refreshEverySeconds: TimeInterval = 30 * 60

    let model = AppModel()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        Theme.colourTitles()
        UNUserNotificationCenter.current().delegate = self
        // A background push needs no permission from the person, only a
        // token. Asking to show notifications waits until they turn a list's
        // notifications on.
        application.registerForRemoteNotifications()

        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshTask, using: .main) { task in
            MainActor.assumeIsolated { self.refresh(task) }
        }
        Task { await model.start() }
        return true
    }

    // MARK: - Push (ADR 0023)

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        model.registerForPush(deviceToken: [UInt8](deviceToken))
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: any Error
    ) {
        // No token: the simulator, or no network yet. The app still syncs
        // whenever it is opened, and asks again the next time it starts.
    }

    /// A wake push. It carries three keys and no content (M1): the only thing
    /// done with it is to sync, and whatever is shown afterwards is composed
    /// from what the sync brought.
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        let push = WakePush(
            type: userInfo["type"] as? String,
            listId: userInfo["listId"] as? String,
            seq: userInfo["seq"] as? String
        )
        // Not a wake this build knows: ignored, which costs nothing.
        guard push != nil else { return .noData }
        return await model.wake() ? .newData : .noData
    }

    #if DEBUG
        /// A simulator cannot hand over a silent push: `simctl push` turns it into
        /// an old-style background fetch. So `-demo news` does the handing over,
        /// a few seconds after the app has left the screen.
        func rehearsePush() {
            let application = UIApplication.shared
            let time = application.beginBackgroundTask()
            Task {
                try? await Task.sleep(for: .seconds(3))
                _ = await self.application(application, didReceiveRemoteNotification: Demo.push)
                application.endBackgroundTask(time)
            }
        }
    #endif

    // MARK: - The system's own schedule

    /// Asks to be woken some time after the app leaves the screen: the floor
    /// under a push that was held back or never came.
    func scheduleRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: Self.refreshTask)
        request.earliestBeginDate = Date(timeIntervalSinceNow: Self.refreshEverySeconds)
        try? BGTaskScheduler.shared.submit(request)
    }

    private func refresh(_ task: BGTask) {
        scheduleRefresh()
        let work = Task {
            _ = await model.wake()
            task.setTaskCompleted(success: !Task.isCancelled)
        }
        task.expirationHandler = { work.cancel() }
    }

    // MARK: - Notifications

    /// The app is on screen: what changed is already in front of the person.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        []
    }

    /// A notification was tapped. Which list it was about is all it carries.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let listId = response.notification.request.content.userInfo[SystemNotificationPoster.listIdKey] as? String
        guard let listId else { return }
        await MainActor.run { model.opened(listId: listId) }
    }
}
